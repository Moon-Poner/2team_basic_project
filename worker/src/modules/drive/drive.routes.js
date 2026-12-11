import { Hono } from 'hono';
import { requireAuth } from '../../middleware/requireAuth.js';
import { getIo, onlineUserIds } from '../../realtime/io.js';
import { waitUntil } from '../../env.js';
import { findUserById } from '../auth/auth.service.js';
import * as drive from './drive.service.js';
import { headerName, checkUploadName, streamToR2 } from './upload.js';
import { signDownload, verifyDownload, LINK_SECONDS } from './downloadLink.js';
import contentRoutes from './content.routes.js'; // [편집기 시험판 A]
import { scheduleIndexSync } from '../bot/indexer.js';
import { isGoogleStored } from './googleKinds.js';
import { createGoogleFile, openGoogleFile, renameInGoogle, exportGoogleFile, convertToGoogle, listShares, addShare, updateShare, removeShare, setLinkAccess, trashInGoogle, deleteInGoogle, googleRowsOf, pullGoogleChanges } from './googleFiles.js';
import { isAdmin } from '../../lib/roles.js';

// 공유 드라이브 API. 권한 확인은 모두 drive.service → permissions.assertCan 에서 (S1)
// DriveError(상태 코드 + 문구)는 index.js 의 공통 오류 처리가 그 코드로 답한다
const router = new Hono();
const { versionOf } = drive;

// 드라이브가 바뀌면 접속한 모두에게 "바뀌었다"만 알림 → 각자 화면이 다시 불러옴 (못 보는 폴더 정보가 새지 않게 내용은 안 보냄)
const changed = () => {
  scheduleIndexSync();
  getIo().emit('drive:changed', {});
};

// 주소의 :id → 숫자. 'root' 는 맨 위(null)
function idParam(value, { allowRoot = false } = {}) {
  if (allowRoot && value === 'root') return null;
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new drive.DriveError(404, '찾을 수 없어요.');
  return id;
}
// 본문의 폴더 id: null(맨 위) / 숫자 / 없음(undefined)
function folderRef(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return idParam(value);
}
const body = async (c) => (await c.req.json().catch(() => ({}))) ?? {};

// 바로 보기(inline)로 보낼 때 쓰는 형식: 안전한 것만 그대로 (나머지는 그냥 데이터로)
const INLINE_SAFE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp', 'application/pdf', 'text/plain']);
function inlineType(mimeType) {
  const type = String(mimeType ?? '').split(';')[0].trim().toLowerCase();
  return INLINE_SAFE.has(type) ? type : 'application/octet-stream';
}

// 파일 알림 (11단계): 지금 접속해 있는 사람 중 그 폴더를 볼 수 있는 사람에게만 (올린 사람 빼고)
async function notifyFileAdded(uploader, folderId, files) {
  try {
    const online = (await onlineUserIds()).filter((id) => id !== uploader.id);
    const { folder, userIds } = await drive.viewersOf(folderId, online);
    if (!folder || !userIds.length) return;
    await getIo()
      .to(userIds.map((id) => `user:${id}`))
      .emit('drive:file-added', { folder, files: files.map((f) => ({ id: f.id, name: f.name })), by: { id: uploader.id, nickname: uploader.nickname } });
  } catch (err) {
    console.error('[drive:file-added]', err);
  }
}

// GET /api/drive/download/:token — 서명 주소로 내려받기 (S5). 로그인 헤더 대신 60초짜리 표 → requireAuth 보다 위에
router.get('/download/:token', async (c) => {
  const { userId, fileId, inline } = await verifyDownload(c.req.param('token'));
  const user = await findUserById(userId);
  if (!user) throw new drive.DriveError(410, '잘못된 내려받기 주소예요.');
  let file = await drive.findFile(user, fileId, 'view'); // 받는 순간 권한을 다시 확인
  if (isGoogleStored(file.storedName)) {
    // 구글 문서: 화면 안에서 보기는 구글 편집 화면으로 (여기서는 내용을 주지 않음), 내려받기는 오피스 파일로 바꿔서
    if (inline) return c.json({ message: '구글 문서는 편집기 탭에서 열어 주세요.' }, 400);
    const res = await exportGoogleFile(user, file);
    waitUntil(drive.logActivity(user.id, 'download', { folderId: file.folderId, fileId: file.id, detail: { name: file.name } }));
    return res;
  }
  let obj = await drive.storage().get(file.storedName);
  if (!obj) {
    // [편집기 시험판 A] 그 사이 편집기가 새 내용으로 바꿔 끼워 예전 파일이 지워졌으면 → 한 번만 다시 찾아 새 내용을 보냄
    const fresh = await drive.findFile(user, fileId, 'view');
    if (fresh.storedName !== file.storedName) {
      file = fresh;
      obj = await drive.storage().get(file.storedName);
    }
  }
  if (!obj) return c.json({ message: '파일 내용이 서버에 없어요. 관리자에게 알려 주세요.' }, 404);

  const encoded = encodeURIComponent(file.name);
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    // 이 주소를 바로 열어도 파일 안의 스크립트가 우리 사이트 권한으로 돌지 못하게 (HTML·SVG 로 로그인 정보 훔치기 방지)
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
    'X-File-Version': versionOf(file.storedName), // [편집기 시험판 A] 편집기가 저장할 때 "이 판을 고쳤다"고 알려 줌
    'Access-Control-Expose-Headers': 'X-File-Version',
    'Content-Length': String(obj.size),
    'Content-Type': inline ? inlineType(file.mimeType) : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encoded}`,
  };
  // 화면 안에서 보기(inline: 미리보기·편집기)는 기록하지 않음 → 페이지를 열 때마다 "내려받기"가 쌓이지 않게
  if (!inline) waitUntil(drive.logActivity(user.id, 'download', { folderId: file.folderId, fileId: file.id, detail: { name: file.name } }));
  return new Response(obj.body, { headers });
});

// 이 아래는 모두 로그인 필요
router.use(requireAuth);

// GET /api/drive/tree → { canCreateRoot, folders }
router.get('/tree', async (c) => c.json(await drive.getTree(c.get('user'))));

// GET /api/drive/search?q=&from=&to=&folderId=&kind=&limit= → { files, total }  내가 볼 수 있는 파일 중 이름·날짜·폴더·종류로 찾기
router.get('/search', async (c) => {
  const qp = (k) => c.req.query(k) || null;
  const folderId = qp('folderId') === null ? null : idParam(qp('folderId'));
  return c.json(
    await drive.searchFiles(c.get('user'), { q: qp('q') ?? '', from: qp('from'), to: qp('to'), folderId, kind: qp('kind'), limit: qp('limit') ?? 20 }),
  );
});

// GET /api/drive/folders/:id/contents  (:id = root 면 맨 위)
router.get('/folders/:id/contents', async (c) => c.json(await drive.getContents(c.get('user'), idParam(c.req.param('id'), { allowRoot: true }))));

// POST /api/drive/folders { parentId: null|id, name } → 201 { folder }
router.post('/folders', async (c) => {
  const user = c.get('user');
  const b = await body(c);
  const folder = await drive.createFolder(user, { parentId: folderRef(b.parentId ?? null), name: b.name });
  await drive.logActivity(user.id, 'create_folder', { folderId: folder.id, detail: { name: folder.name } });
  changed();
  return c.json({ folder }, 201);
});

// PATCH /api/drive/folders/:id { name?, parentId? }
router.patch('/folders/:id', async (c) => {
  const user = c.get('user');
  const id = idParam(c.req.param('id'));
  const b = await body(c);
  const { before, after } = await drive.updateFolder(user, id, { name: b.name, parentId: folderRef(b.parentId) });
  if (before.name !== after.name) await drive.logActivity(user.id, 'rename', { folderId: id, detail: { from: before.name, to: after.name } });
  if (before.parentId !== after.parentId) await drive.logActivity(user.id, 'move', { folderId: id, detail: { from: before.parentId, to: after.parentId } });
  changed();
  return c.json({ folder: after });
});

// DELETE /api/drive/folders/:id → 휴지통으로
router.delete('/folders/:id', async (c) => {
  const user = c.get('user');
  const id = idParam(c.req.param('id'));
  const folder = await drive.trashFolder(user, id);
  await drive.logActivity(user.id, 'delete', { folderId: id, detail: { name: folder.name } });
  waitUntil(drive.googleFilesUnder(id).then((rows) => trashInGoogle(rows, true))); // 안에 든 구글 문서도 구글 휴지통으로
  changed();
  return c.json({ ok: true });
});

// GET/PUT /api/drive/folders/:id/permissions  (관리 권한)
router.get('/folders/:id/permissions', async (c) => c.json(await drive.getPermissions(c.get('user'), idParam(c.req.param('id')))));
router.put('/folders/:id/permissions', async (c) => {
  const user = c.get('user');
  const id = idParam(c.req.param('id'));
  const result = await drive.setPermissions(user, id, await body(c));
  await drive.logActivity(user.id, 'permission', {
    folderId: id,
    detail: { inherit: result.folder.inherit, botEnabled: result.folder.botEnabled, grants: result.grants.length },
  });
  changed();
  return c.json(result);
});

// POST /api/drive/folders/:id/files  본문 = 파일 하나 그대로, 헤더 X-File-Name(encodeURIComponent) · Content-Type → 201 { files: [{ id, name, size }] }
// (여러 개는 화면이 하나씩 차례로 보낸다)
router.post('/folders/:id/files', async (c) => {
  const user = c.get('user');
  const folderId = idParam(c.req.param('id'));
  const original = headerName(c);
  if (!original) return c.json({ message: '올릴 파일을 골라 주세요.' }, 400);
  await drive.assertCanUpload(user, folderId); // R2 에 쓰기 전에 폴더·권한부터
  checkUploadName(original); // 실행 파일이면 여기서 거절 → 저장 안 됨
  const saved = await streamToR2(c);
  let files;
  try {
    files = await drive.saveUploadedFiles(user, folderId, [{ originalname: original, ...saved }]);
  } catch (err) {
    await drive.removeStored([saved.filename]); // DB 기록 실패 → R2 에 쓴 파일도 지움 (주인 없는 파일이 남지 않게)
    throw err;
  }
  for (const f of files) await drive.logActivity(user.id, 'upload', { folderId, fileId: f.id, detail: { name: f.name, size: f.size } });
  changed();
  waitUntil(notifyFileAdded(user, folderId, files)); // 응답을 먼저 보내고 알림은 뒤에
  // version: 브라우저가 이 파일 글을 뽑아 봇에게 보낼 때 "이 판" 표시 (bot/indexer.js)
  return c.json({ files: files.map((f) => ({ ...f, version: versionOf(saved.filename) })) }, 201);
});

// POST /api/drive/folders/:id/google { kind: document|spreadsheet|presentation, name } → 201 { file }
// 만든 사람의 구글 드라이브에 빈 문서를 만들고, 이 폴더에 "구글 문서 파일"로 넣는다 (googleFiles.js)
router.post('/folders/:id/google', async (c) => {
  const user = c.get('user');
  const folderId = idParam(c.req.param('id'));
  const file = await createGoogleFile(user, folderId, await body(c));
  await drive.logActivity(user.id, 'upload', { folderId, fileId: file.id, detail: { name: file.name, size: 0 } });
  changed();
  waitUntil(notifyFileAdded(user, folderId, [file]));
  return c.json({ file }, 201);
});

// POST /api/drive/files/:id/google → { url, kind, email, role, owner, canManage }  구글 편집 화면 주소 (구글 권한 그대로, 관리자는 편집자로 넣어 줌)
router.post('/files/:id/google', async (c) => c.json(await openGoogleFile(c.get('user'), idParam(c.req.param('id')))));

// 구글 문서 공유 (만든 사람만, 구글 공유 창과 같은 내용 — 구글 권한을 그대로 바꿈)
//   GET    /files/:id/google/shares                → { people, link, members }
//   POST   /files/:id/google/shares { userId, role: reader|commenter|writer, notify } → 201 { id, nickname }  (TeamTalk 사람을 이름으로)
//   PATCH  /files/:id/google/shares/:pid { role }  DELETE /files/:id/google/shares/:pid   (관리자는 편집자 아래로 못 내림)
//   PUT    /files/:id/google/link { role: null|reader|commenter|writer }  일반 액세스 (제한됨 / 링크가 있는 모든 사용자)
const permParam = (c) => {
  const pid = c.req.param('pid');
  if (!/^[\w-]{1,100}$/.test(pid)) throw new drive.DriveError(404, '그 공유를 찾을 수 없어요.');
  return pid;
};
const logShare = (c, id, detail) => drive.logActivity(c.get('user').id, 'permission', { fileId: id, detail: { google: detail } });
router.get('/files/:id/google/shares', async (c) => c.json(await listShares(c.get('user'), idParam(c.req.param('id')))));
router.post('/files/:id/google/shares', async (c) => {
  const id = idParam(c.req.param('id'));
  const b = await body(c);
  const result = await addShare(c.get('user'), id, b);
  await logShare(c, id, { addUser: Number(b.userId), role: b.role });
  return c.json(result, 201);
});
router.patch('/files/:id/google/shares/:pid', async (c) => {
  const id = idParam(c.req.param('id'));
  const role = (await body(c)).role;
  const result = await updateShare(c.get('user'), id, permParam(c), { role });
  await logShare(c, id, { role });
  return c.json(result);
});
router.delete('/files/:id/google/shares/:pid', async (c) => {
  const id = idParam(c.req.param('id'));
  const result = await removeShare(c.get('user'), id, permParam(c));
  await logShare(c, id, { remove: true });
  return c.json(result);
});
router.put('/files/:id/google/link', async (c) => {
  const id = idParam(c.req.param('id'));
  const role = (await body(c)).role ?? null;
  const result = await setLinkAccess(c.get('user'), id, role);
  await logShare(c, id, { link: role });
  return c.json(result);
});

// POST /api/drive/google-sync → { checked, trashed, restored, skipped }  구글에서 지운·되살린 문서를 지금 바로 맞춤 (관리자만, 평소엔 2시간마다 자동)
router.post('/google-sync', async (c) => {
  if (!isAdmin(c.get('user'))) return c.json({ message: '관리자만 할 수 있어요.' }, 403);
  return c.json(await pullGoogleChanges());
});

// POST /api/drive/files/:id/to-google → 201 { file }  워드·엑셀·PPT·CSV 를 구글 문서 사본으로 (같은 폴더, 원본은 그대로)
router.post('/files/:id/to-google', async (c) => {
  const user = c.get('user');
  const file = await convertToGoogle(user, idParam(c.req.param('id')));
  await drive.logActivity(user.id, 'upload', { folderId: file.folderId, fileId: file.id, detail: { name: file.name, size: 0 } });
  changed();
  waitUntil(notifyFileAdded(user, file.folderId, [file]));
  return c.json({ file }, 201);
});

// GET /api/drive/files/:id → { file }  (채팅 파일 카드, 보는 사람 권한)
router.get('/files/:id', async (c) => c.json({ file: await drive.fileCard(c.get('user'), idParam(c.req.param('id'))) }));

// POST /api/drive/files/:id/link { inline? } → { url, expiresIn }
router.post('/files/:id/link', async (c) => {
  const user = c.get('user');
  const file = await drive.findFile(user, idParam(c.req.param('id')), 'view');
  const token = await signDownload(user.id, file.id, { inline: Boolean((await body(c)).inline) });
  return c.json({ url: `/api/drive/download/${token}`, expiresIn: LINK_SECONDS });
});

// PATCH /api/drive/files/:id { name?, folderId? }
router.patch('/files/:id', async (c) => {
  const user = c.get('user');
  const id = idParam(c.req.param('id'));
  const b = await body(c);
  const folderId = b.folderId === undefined ? undefined : idParam(b.folderId);
  const { before, after, storedName } = await drive.updateFile(user, id, { name: b.name, folderId });
  if (before.name !== after.name && isGoogleStored(storedName)) waitUntil(renameInGoogle(id, after.name));
  if (before.name !== after.name) await drive.logActivity(user.id, 'rename', { fileId: id, folderId: after.folderId, detail: { from: before.name, to: after.name } });
  if (before.folderId !== after.folderId) await drive.logActivity(user.id, 'move', { fileId: id, folderId: after.folderId, detail: { from: before.folderId, to: after.folderId } });
  changed();
  return c.json({ file: after });
});

// DELETE /api/drive/files/:id → 휴지통으로
router.delete('/files/:id', async (c) => {
  const user = c.get('user');
  const id = idParam(c.req.param('id'));
  const file = await drive.trashFile(user, id);
  await drive.logActivity(user.id, 'delete', { fileId: id, folderId: file.folderId, detail: { name: file.name } });
  if (isGoogleStored(file.storedName)) waitUntil(googleRowsOf(id).then((rows) => trashInGoogle(rows, true))); // 구글 문서면 구글 휴지통으로
  changed();
  return c.json({ ok: true });
});

// GET /api/drive/trash
router.get('/trash', async (c) => c.json(await drive.listTrash(c.get('user'))));

// 휴지통 한 항목 복원·영구 삭제 (한 개 · 모두 에서 같이 씀). kind: 'folders' | 'files'
async function restoreItem(user, kind, id) {
  if (kind === 'folders') {
    const folder = await drive.restoreFolder(user, id);
    await drive.logActivity(user.id, 'restore', { folderId: id, detail: { name: folder.name } });
    waitUntil(drive.googleFilesUnder(id, { activeOnly: true }).then((rows) => trashInGoogle(rows, false))); // 구글 휴지통에서도 꺼냄
  } else {
    const file = await drive.restoreFile(user, id);
    await drive.logActivity(user.id, 'restore', { fileId: id, folderId: file.folderId, detail: { name: file.name } });
    waitUntil(googleRowsOf(id).then((rows) => trashInGoogle(rows, false)));
  }
}
async function purgeItem(user, kind, id) {
  if (kind === 'folders') {
    const { folder, fileCount, google } = await drive.purgeFolder(user, id);
    await drive.logActivity(user.id, 'purge', { folderId: id, detail: { name: folder.name, fileCount } });
    waitUntil(deleteInGoogle(google)); // 구글에서도 영구 삭제
  } else {
    const file = await drive.purgeFile(user, id);
    await drive.logActivity(user.id, 'purge', { fileId: id, folderId: file.folderId, detail: { name: file.name } });
    waitUntil(deleteInGoogle(file.google));
  }
}
const TRASH_KINDS = new Set(['folders', 'files']);

// 모두 복원 · 휴지통 비우기: 내가 할 수 있는 항목만 (복원 = 편집 권한, 영구 삭제 = 관리 권한)
// 요청 하나에 최대 BULK_MAX 개 (Cloudflare 무료 요금제의 요청당 외부 호출 50번 한도 — 구글 문서마다 구글 호출이 생김)
//   → { done, failed, remaining }  remaining > 0 이면 화면이 한 번 더 부른다
const BULK_MAX = 15;
async function bulk(c, pick, work) {
  const user = c.get('user');
  const trash = await drive.listTrash(user);
  // 폴더 먼저 (폴더를 복원·삭제하면 안에 든 것도 같이 처리됨)
  const items = [...trash.folders.map((f) => ({ ...f, kind: 'folders' })), ...trash.files.map((f) => ({ ...f, kind: 'files' }))].filter(pick);
  let done = 0;
  let failed = 0;
  for (const item of items.slice(0, BULK_MAX)) {
    try {
      await work(user, item.kind, item.id);
      done += 1;
    } catch {
      failed += 1; // 이름 겹침·이미 같이 처리됨 등 — 다음 항목 계속
    }
  }
  if (done) changed();
  return c.json({ done, failed, remaining: Math.max(0, items.length - BULK_MAX) });
}

// POST /api/drive/trash/restore-all → 모두 복원
router.post('/trash/restore-all', (c) => bulk(c, () => true, restoreItem));

// DELETE /api/drive/trash → 휴지통 비우기 (관리 권한 있는 항목만 영구 삭제, 되돌릴 수 없음)
router.delete('/trash', (c) => bulk(c, (item) => item.canPurge, purgeItem));

// POST /api/drive/trash/:kind/:id/restore
router.post('/trash/:kind/:id/restore', async (c) => {
  const kind = c.req.param('kind');
  if (!TRASH_KINDS.has(kind)) return c.json({ message: '없는 API 주소예요.' }, 404);
  await restoreItem(c.get('user'), kind, idParam(c.req.param('id')));
  changed();
  return c.json({ ok: true });
});

// DELETE /api/drive/trash/:kind/:id → 영구 삭제 (관리 권한, 되돌릴 수 없음)
router.delete('/trash/:kind/:id', async (c) => {
  const kind = c.req.param('kind');
  if (!TRASH_KINDS.has(kind)) return c.json({ message: '없는 API 주소예요.' }, 404);
  await purgeItem(c.get('user'), kind, idParam(c.req.param('id')));
  changed();
  return c.json({ ok: true });
});

// [편집기 시험판 A] PUT /files/:id/content — 웹 편집기에서 저장 (지우려면 이 줄과 위 import 만)
router.route('/', contentRoutes);

export default router;
