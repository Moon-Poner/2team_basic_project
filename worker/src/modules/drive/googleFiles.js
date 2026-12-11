import { pool, batch } from '../../lib/db.js';
import { DriveError } from './errors.js';
import { GOOGLE_KINDS, GOOGLE_PREFIX, isGoogleStored, stripGoogleExt } from './googleKinds.js';
import { assertCanUpload, cleanFileName, findFile, storage, loadContext, folderHidden, logActivity } from './drive.service.js';
import { NOW } from '../../lib/db.js';
import { getIo } from '../../realtime/io.js';
import { googleError, hasScope, isConfigured, DRIVE_SCOPE } from '../google/google.oauth.js';
import { getAccount } from '../google/google.store.js';
import * as gdrive from '../google/google.drive.js';
import { isAdmin } from '../../lib/roles.js';

// 구글 문서 파일: 드라이브 "새 파일"에서 구글 문서·시트·슬라이드를 만들고, 편집기 탭 안에 구글 편집 화면을 띄운다.
//
// - 파일은 만든 사람의 구글 드라이브 "TeamTalk" 폴더에 생긴다 (범위 drive.file: TeamTalk 이 만든 파일만 만질 수 있음)
// - TeamTalk 드라이브에는 이름·폴더만 (files 표, stored_name = 'google:<구글 id>') → 폴더 권한(목록에 보이는지)·휴지통·활동 기록은 보통 파일과 같음
// - 공유는 **구글 권한 그대로**: 만든 사람이 TeamTalk "공유" 창(구글 공유 창과 같은 모양)이나 구글 화면에서 정한다
//     사용자별(뷰어·댓글 작성자·편집자) + 일반 액세스(제한됨 / 링크가 있는 모든 사용자)
//     구글 편집 화면 안의 공유 버튼은 TeamTalk 안(iframe)에서 막혀 있어서 TeamTalk 창이 구글 API 로 대신 바꾼다
// - 관리자(role=admin)는 언제나 편집자: 관리자가 열면 편집자로 넣고, 공유 창에서 낮추거나 뺄 수 없다
// - 공유받지 않은 사람이 열면 "만든 사람에게 공유를 요청하세요"
// - TeamTalk 휴지통·복원·영구 삭제는 구글에도 똑같이 (구글 휴지통 · 꺼내기 · 영구 삭제)

export const ROLES = ['reader', 'commenter', 'writer'];
const RANK = { reader: 1, commenter: 2, writer: 3, fileOrganizer: 3, organizer: 3, owner: 4 };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const lower = (v) => String(v ?? '').trim().toLowerCase();

const notConfigured = () =>
  googleError(503, '구글 문서는 지금 이용할 수 없어요 (관리자가 구글 연동 설정을 해야 해요).', 'google_not_configured');
const connectNeeded = (message) => googleError(409, message, 'google_connect_needed');

export const editUrl = (kind, googleId, email) =>
  `https://docs.google.com/${GOOGLE_KINDS[kind].path}/d/${encodeURIComponent(googleId)}/edit${email ? `?authuser=${encodeURIComponent(email)}` : ''}`;

async function googleRow(fileId) {
  const [[row]] = await pool.query(
    `SELECT g.google_id AS googleId, g.kind, g.owner_id AS ownerId, g.owner_email AS ownerEmail, u.nickname AS ownerName
       FROM google_files g LEFT JOIN users u ON u.id = g.owner_id WHERE g.file_id = ?`,
    [fileId],
  );
  return row ?? null;
}

// 만든 사람의 구글 연결로 부르다가 연결이 끊겼으면 알아들을 수 있는 말로
// 만든 사람이 그 문서를 만든 구글 계정 그대로 연결돼 있어야 함 (다른 계정으로 바꿔 연결하면 그 계정에는 이 문서 권한이 없음)
async function asOwner(g, work) {
  if (!g.ownerId) throw googleError(409, '이 문서를 만든 사람이 TAVO 에 없어서 공유를 확인할 수 없어요.', 'google_owner_gone');
  if (g.ownerEmail) {
    const now = await getAccount(g.ownerId);
    if (now?.email && lower(now.email) !== lower(g.ownerEmail)) {
      throw googleError(409, `${g.ownerName ?? '만든 사람'}님이 이 문서를 만든 구글 계정(${g.ownerEmail})이 아닌 다른 계정으로 연결돼 있어요. 그 계정으로 다시 연결해야 해요.`, 'google_owner_account_changed');
    }
  }
  try {
    return await work(g.ownerId);
  } catch (err) {
    if (err.code === 'google_reconnect' || err.code === 'google_not_connected') {
      throw googleError(409, `이 문서를 만든 ${g.ownerName ?? '사람'}님의 구글 연결이 끊겨서 지금은 공유를 확인할 수 없어요. ${g.ownerName ?? '만든 사람'}님이 구글 계정을 다시 연결하면 열려요.`, 'google_owner_disconnected');
    }
    throw err;
  }
}

// TeamTalk 사람 목록 (봇 빼고). 공유에 쓸 이메일 = TeamTalk 에 연결한 구글 계정 > 프로필 "구글 메일"
// (회사 메일은 구글 계정이 아닐 수 있어서 쓰지 않음)
async function teamMembers() {
  const [rows] = await pool.query(
    `SELECT u.id AS userId, u.nickname, u.department, u.role, u.google_email AS profileEmail, a.google_email AS googleEmail
       FROM users u LEFT JOIN google_accounts a ON a.user_id = u.id
      WHERE u.role <> 'bot' ORDER BY u.department IS NULL, u.department, u.nickname`,
  );
  return rows.map((r) => ({
    userId: r.userId,
    nickname: r.nickname,
    department: r.department ?? null,
    isAdmin: isAdmin(r),
    email: r.googleEmail || r.profileEmail || null,
    emailFrom: r.googleEmail ? 'google' : r.profileEmail ? 'profile' : null,
    emails: [r.googleEmail, r.profileEmail].filter(Boolean).map(lower),
  }));
}

// 이메일 → TeamTalk 사람 (구글 계정 이메일·프로필 이메일 둘 다로 찾음)
function byEmail(team) {
  const map = new Map();
  for (const m of team) for (const e of m.emails) if (!map.has(e)) map.set(e, m);
  return map;
}
const membersByEmail = async () => byEmail(await teamMembers());

// 이 구글 계정이 문서에 가진 권한 (개인 공유와 링크 공유 중 높은 것) → 'owner'|'writer'|'commenter'|'reader'|null
function roleOf(perms, email) {
  let best = null;
  for (const p of perms) {
    const mine = (p.type === 'user' && lower(p.emailAddress) === lower(email)) || p.type === 'anyone';
    if (mine && (!best || (RANK[p.role] ?? 0) > (RANK[best] ?? 0))) best = p.role === 'owner' ? 'owner' : p.role;
  }
  return best;
}

// 이 사람의 구글 이메일들: TeamTalk 에 연결한 구글 계정 + 프로필의 구글 메일 (공유는 둘 중 하나로 들어가 있을 수 있음)
async function emailsOf(userId) {
  const [[row]] = await pool.query(
    'SELECT a.google_email AS connected, u.google_email AS profile FROM users u LEFT JOIN google_accounts a ON a.user_id = u.id WHERE u.id = ?',
    [userId],
  );
  return [...new Set([row?.connected, row?.profile].filter(Boolean).map(lower))];
}

// 구글 쪽 파일을 TeamTalk 폴더에 "구글 문서 파일"로 넣기 (실패하면 구글에 만든 것은 휴지통으로)
async function addToFolder(user, folderId, { googleId, kind, fileName, ownerEmail }) {
  const meta = GOOGLE_KINDS[kind];
  try {
    await assertCanUpload(user, folderId); // 구글에서 만드는 사이 폴더가 휴지통에 갔거나 권한이 바뀌었을 수 있음
    const stored = `${GOOGLE_PREFIX}${googleId}`;
    const results = await batch([
      ['INSERT INTO files (folder_id, original_name, stored_name, mime_type, size_bytes, uploaded_by) VALUES (?, ?, ?, ?, 0, ?)', [folderId, fileName, stored, meta.mime, user.id]],
      [
        'INSERT INTO google_files (file_id, google_id, kind, owner_id, owner_email) VALUES ((SELECT id FROM files WHERE stored_name = ?), ?, ?, ?, ?)',
        [stored, googleId, kind, user.id, ownerEmail ? lower(ownerEmail) : null],
      ],
    ]);
    return { id: results[0].meta.last_row_id, name: fileName, size: 0, folderId };
  } catch (err) {
    await gdrive.trashFile(user.id, googleId).catch(() => {}); // 주인 없는 구글 문서가 남지 않게
    throw err;
  }
}

// 내 구글 계정이 드라이브 권한까지 연결돼 있어야 만들 수 있음
async function assertCanMake(user) {
  if (!isConfigured()) throw notConfigured();
  const account = await getAccount(user.id);
  if (!account) throw connectNeeded('구글 문서를 만들려면 먼저 구글 계정을 연결해 주세요.');
  if (!hasScope(account.scope, DRIVE_SCOPE)) throw connectNeeded('구글 계정을 다시 연결하면서 "Google Drive 파일" 권한에 체크해 주세요.');
  return account;
}

// ── 만들기 ── POST /api/drive/folders/:id/google { kind, name } → { id, name, size, folderId }
export async function createGoogleFile(user, folderId, { kind, name }) {
  const meta = GOOGLE_KINDS[kind];
  if (!meta) throw new DriveError(400, '구글 문서·시트·슬라이드 중에서 골라 주세요.');
  await assertCanUpload(user, folderId);
  const base = cleanFileName(stripGoogleExt(name));
  const fileName = cleanFileName(`${base}.${meta.ext}`);
  const account = await assertCanMake(user);
  const created = await gdrive.createFile(user.id, { name: base, mimeType: meta.mime });
  return addToFolder(user, folderId, { googleId: created.id, kind, fileName, ownerEmail: account.email });
}

// ── 오피스 파일 → 구글 사본 ── POST /api/drive/files/:id/to-google → { file }
// 워드·엑셀·PPT(·CSV)를 구글 문서·시트·슬라이드로 바꾼 "사본"을 같은 폴더에 만든다 (원본은 그대로)
// → 편집기에서 보기만 되던 워드·PPT 도 구글 화면에서 여러 명이 같이 고칠 수 있음
const CONVERTIBLE = {
  docx: 'document',
  xlsx: 'spreadsheet',
  csv: 'spreadsheet',
  pptx: 'presentation',
};
const MAX_CONVERT_MB = 20; // 구글 변환이 잘 되는 크기 + Worker 메모리 여유

export const convertibleKind = (name) => CONVERTIBLE[/\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? ''] ?? null;

// 같은 폴더에 같은 이름이 있으면 "이름 (2).gdoc" 처럼 (같은 파일을 두 번 바꿔도 구분되게)
async function freeName(folderId, base, ext) {
  const [rows] = await pool.query('SELECT original_name AS name FROM files WHERE folder_id = ? AND deleted_at IS NULL', [folderId]);
  const taken = new Set(rows.map((r) => r.name.toLowerCase()));
  for (let i = 1; i < 100; i += 1) {
    const name = cleanFileName(i === 1 ? `${base}.${ext}` : `${base} (${i}).${ext}`);
    if (!taken.has(name.toLowerCase())) return name;
  }
  return cleanFileName(`${base} ${Date.now()}.${ext}`);
}

export async function convertToGoogle(user, fileId) {
  const file = await findFile(user, fileId, 'view'); // 볼 수 있으면 사본을 만들 수 있음 (넣을 폴더 편집 권한은 아래에서)
  const kind = convertibleKind(file.name);
  if (!kind || isGoogleStored(file.storedName)) throw new DriveError(400, '워드·엑셀·PPT·CSV 파일만 구글 문서로 바꿀 수 있어요.');
  await assertCanUpload(user, file.folderId);
  const account = await assertCanMake(user);
  if (file.size > MAX_CONVERT_MB * 1024 * 1024) throw new DriveError(413, `${MAX_CONVERT_MB}MB 넘는 파일은 구글 문서로 바꿀 수 없어요.`);

  const obj = await storage().get(file.storedName);
  if (!obj) throw new DriveError(404, '파일 내용이 서버에 없어요. 관리자에게 알려 주세요.');
  const base = file.name.replace(/\.[^.]+$/, '');
  const meta = GOOGLE_KINDS[kind];
  const created = await gdrive.uploadAndConvert(user.id, { name: base, mimeType: meta.mime, body: await obj.arrayBuffer(), sourceType: obj.httpMetadata?.contentType || file.mimeType });
  return addToFolder(user, file.folderId, { googleId: created.id, kind, fileName: await freeName(file.folderId, base, meta.ext), ownerEmail: account.email });
}

// ── 열기 ── POST /api/drive/files/:id/google → { url, kind, email, role, owner, canManage }
// 구글 권한을 그대로 따른다. 관리자는 편집자가 아니면 편집자로 넣어 줌. 공유받지 않았으면 403 (google_not_shared)
export async function openGoogleFile(user, fileId) {
  if (!isConfigured()) throw notConfigured();
  const file = await findFile(user, fileId, 'view'); // TeamTalk 폴더를 볼 수 있어야 (목록에 보이는 사람만)
  if (!isGoogleStored(file.storedName)) throw new DriveError(400, '구글 문서 파일이 아니에요.');
  const g = await googleRow(fileId);
  if (!g) throw new DriveError(404, '구글 문서 정보를 찾을 수 없어요.');
  const isOwner = g.ownerId === user.id;
  const base = { kind: g.kind, owner: g.ownerName ?? null, canManage: isOwner };
  if (isOwner) {
    // 문서는 만든 구글 계정에 있으니 그 계정으로 연다 (지금 다른 계정으로 연결해 있어도)
    const account = await getAccount(user.id);
    const email = g.ownerEmail ?? account?.email;
    if (!email) throw connectNeeded('구글 문서를 열려면 내 구글 계정을 연결해 주세요.');
    return { ...base, url: editUrl(g.kind, g.googleId, email), email, role: 'owner' };
  }

  const emails = await emailsOf(user.id); // 연결한 구글 계정 + 프로필 구글 메일 (공유는 둘 중 하나로 들어가 있음)
  if (!emails.length) throw connectNeeded('구글 문서를 열려면 구글 계정을 연결하거나, 프로필에 구글 메일을 넣어 주세요.');
  const perms = await asOwner(g, (ownerId) => gdrive.listPermissions(ownerId, g.googleId));
  let found = emails.map((email) => ({ email, role: roleOf(perms, email) })).find((x) => x.role);
  if (isAdmin(user) && found?.role !== 'writer' && found?.role !== 'owner') {
    // 관리자는 언제나 편집자 (공유가 들어간 메일이 있으면 그 메일, 없으면 첫 메일에)
    const email = found?.email ?? emails[0];
    const mine = perms.find((p) => p.type === 'user' && lower(p.emailAddress) === email);
    await asOwner(g, (ownerId) =>
      mine ? gdrive.updatePermission(ownerId, g.googleId, mine.id, 'writer') : gdrive.addPermission(ownerId, g.googleId, { email, role: 'writer' }),
    );
    found = { email, role: 'writer' };
  }
  if (!found) {
    throw googleError(403, `${g.ownerName ?? '만든 사람'}님이 아직 이 문서를 내 구글 계정(${emails.join(', ')})에 공유하지 않았어요. 공유를 요청해 주세요.`, 'google_not_shared');
  }
  return { ...base, url: editUrl(g.kind, g.googleId, found.email), email: found.email, role: found.role };
}

// ── 공유 창 (만든 사람만) ── 구글 공유 창과 같은 내용
async function ownedGoogleFile(user, fileId) {
  if (!isConfigured()) throw notConfigured();
  const file = await findFile(user, fileId, 'view');
  if (!isGoogleStored(file.storedName)) throw new DriveError(400, '구글 문서 파일이 아니에요.');
  const g = await googleRow(fileId);
  if (!g) throw new DriveError(404, '구글 문서 정보를 찾을 수 없어요.');
  if (g.ownerId !== user.id) throw new DriveError(403, '공유는 이 문서를 만든 사람만 바꿀 수 있어요.');
  return g;
}

// GET /files/:id/google/shares → { people: [{ id, role, email, name, teamtalkName, isAdmin, isOwner }], link: { id, role } | null,
//   members: [{ userId, nickname, department, isAdmin, email, emailFrom, shared }] }
// members: 사용자 추가에서 이름으로 고르기용 TeamTalk 사람 (나 빼고). email 이 없으면 고를 수 없음 (프로필에 이메일 필요)
export async function listShares(user, fileId) {
  const g = await ownedGoogleFile(user, fileId);
  const [perms, team] = await Promise.all([asOwner(g, (ownerId) => gdrive.listPermissions(ownerId, g.googleId)), teamMembers()]);
  const members = byEmail(team);
  const sharedEmails = new Set(perms.filter((p) => p.type === 'user').map((p) => lower(p.emailAddress)));
  const people = perms
    .filter((p) => p.type !== 'anyone')
    .map((p) => {
      const m = members.get(lower(p.emailAddress));
      return {
        id: p.id,
        type: p.type, // user / group / domain
        role: p.role,
        email: p.emailAddress ?? null,
        name: p.displayName ?? null,
        teamtalkName: m?.nickname ?? null,
        isAdmin: Boolean(m?.isAdmin),
        isOwner: p.role === 'owner',
      };
    })
    .sort((a, b) => Number(b.isOwner) - Number(a.isOwner) || String(a.email ?? '').localeCompare(String(b.email ?? '')));
  const anyone = perms.find((p) => p.type === 'anyone');
  return {
    people,
    link: anyone ? { id: anyone.id, role: anyone.role } : null,
    members: team
      .filter((m) => m.userId !== user.id)
      .map(({ emails, ...m }) => ({ ...m, shared: emails.some((e) => sharedEmails.has(e)) })),
  };
}

// 관리자 구글 계정은 편집자 아래로 내리거나 뺄 수 없음
async function assertNotAdminDowngrade(g, permissionId, nextRole) {
  const perms = await asOwner(g, (ownerId) => gdrive.listPermissions(ownerId, g.googleId));
  const p = perms.find((x) => x.id === permissionId);
  if (!p) throw new DriveError(404, '그 공유를 찾을 수 없어요. 이미 빠졌을 수 있어요.');
  if (p.role === 'owner') throw new DriveError(400, '소유자는 바꿀 수 없어요.');
  const m = p.type === 'user' ? (await membersByEmail()).get(lower(p.emailAddress)) : null;
  if (m?.isAdmin && nextRole !== 'writer') throw new DriveError(400, `${m.nickname}님은 관리자라 언제나 편집자예요.`);
}

// POST /files/:id/google/shares { userId, role, notify } → { id }  TeamTalk 사람을 이름으로 골라 공유 (이미 있으면 구글이 권한을 바꿔 줌)
// 이메일은 서버가 정함 (그 사람이 연결한 구글 계정 > 프로필 이메일) → 화면이 아무 이메일이나 보낼 수 없음
export async function addShare(user, fileId, { userId, role, notify }) {
  const g = await ownedGoogleFile(user, fileId);
  if (!ROLES.includes(role)) throw new DriveError(400, '권한은 뷰어·댓글 작성자·편집자 중 하나예요.');
  const m = (await teamMembers()).find((x) => x.userId === Number(userId));
  if (!m) throw new DriveError(404, '그 사람을 찾을 수 없어요.');
  if (!m.email || !EMAIL_RE.test(m.email)) throw new DriveError(400, `${m.nickname}님은 구글 메일이 없어요. 프로필에 구글 메일을 넣거나 구글 계정을 연결해야 공유할 수 있어요.`);
  if (m.isAdmin && role !== 'writer') throw new DriveError(400, `${m.nickname}님은 관리자라 편집자로만 공유돼요.`);
  try {
    const created = await asOwner(g, (ownerId) => gdrive.addPermission(ownerId, g.googleId, { email: lower(m.email), role, notify: Boolean(notify) }));
    return { id: created.id, nickname: m.nickname };
  } catch (err) {
    if (err.code === 'google_share_rejected') throw googleError(400, `${m.nickname}님의 이메일(${m.email})이 구글 계정이 아니라서 구글이 공유를 거절했어요. 프로필의 구글 메일을 구글 계정으로 바꿔 달라고 해 주세요.`, 'google_share_rejected');
    throw err;
  }
}

// PATCH /files/:id/google/shares/:pid { role }
export async function updateShare(user, fileId, permissionId, { role }) {
  const g = await ownedGoogleFile(user, fileId);
  if (!ROLES.includes(role)) throw new DriveError(400, '권한은 뷰어·댓글 작성자·편집자 중 하나예요.');
  await assertNotAdminDowngrade(g, permissionId, role);
  await asOwner(g, (ownerId) => gdrive.updatePermission(ownerId, g.googleId, permissionId, role));
  return { ok: true };
}

// DELETE /files/:id/google/shares/:pid
export async function removeShare(user, fileId, permissionId) {
  const g = await ownedGoogleFile(user, fileId);
  await assertNotAdminDowngrade(g, permissionId, null);
  await asOwner(g, (ownerId) => gdrive.removePermission(ownerId, g.googleId, permissionId));
  return { ok: true };
}

// PUT /files/:id/google/link { role: null|reader|commenter|writer }  일반 액세스: 제한됨 / 링크가 있는 모든 사용자
export async function setLinkAccess(user, fileId, role) {
  const g = await ownedGoogleFile(user, fileId);
  if (role !== null && !ROLES.includes(role)) throw new DriveError(400, '권한은 뷰어·댓글 작성자·편집자 중 하나예요.');
  await asOwner(g, async (ownerId) => {
    const anyone = (await gdrive.listPermissions(ownerId, g.googleId)).find((p) => p.type === 'anyone');
    if (role === null) {
      if (anyone) await gdrive.removePermission(ownerId, g.googleId, anyone.id);
    } else if (anyone) {
      if (anyone.role !== role) await gdrive.updatePermission(ownerId, g.googleId, anyone.id, role);
    } else {
      await gdrive.addLinkPermission(ownerId, g.googleId, role);
    }
  });
  return { role };
}

// ── 휴지통·복원·영구 삭제를 구글에도 ── (응답 뒤 waitUntil 로, 실패해도 TeamTalk 쪽은 그대로)
// TeamTalk 휴지통 → 구글 휴지통 / 복원 → 구글 휴지통에서 꺼냄 / 영구 삭제 → 구글에서도 영구 삭제
// 만든 사람의 구글 연결로 함. 연결이 끊겼거나 구글에서 이미 지웠으면 기록만 남김
const MAX_GOOGLE_CALLS = 40; // Workers 무료: 요청 하나에 바깥 요청 50개까지 (출입증 받기 몇 번 포함)

async function eachInGoogle(rows, label, work) {
  let done = 0;
  for (const r of rows.slice(0, MAX_GOOGLE_CALLS)) {
    if (!r.ownerId) continue;
    try {
      await work(r);
      done += 1;
    } catch (err) {
      if (err.code !== 'google_file_gone') console.error(`[google ${label}]`, r.fileId, err.code ?? err.message);
    }
  }
  if (rows.length > MAX_GOOGLE_CALLS) console.error(`[google ${label}] ${rows.length - MAX_GOOGLE_CALLS}개는 한 번에 처리하지 못함`);
  return done;
}

export const trashInGoogle = (rows, trashed) =>
  isConfigured() ? eachInGoogle(rows, trashed ? 'trash' : 'restore', (r) => gdrive.setTrashed(r.ownerId, r.googleId, trashed)) : Promise.resolve(0);

export const deleteInGoogle = (rows) =>
  isConfigured() ? eachInGoogle(rows, 'delete', (r) => gdrive.deleteFile(r.ownerId, r.googleId)) : Promise.resolve(0);

// 파일 하나 → [{ fileId, googleId, ownerId }] (구글 문서가 아니면 빈 목록)
export async function googleRowsOf(fileId) {
  const [rows] = await pool.query('SELECT file_id AS fileId, google_id AS googleId, owner_id AS ownerId FROM google_files WHERE file_id = ?', [fileId]);
  return rows;
}

// ── 구글 → TeamTalk ── 구글에서 지우거나 휴지통에 넣은 문서(폴더째 포함)를 TeamTalk 에도 맞춤
// Cloudflare 예약 실행(2시간마다, index.js scheduled)과 관리자 "지금 맞추기"가 부른다
//   구글 휴지통 / 영구 삭제 → TeamTalk 휴지통 (영구 삭제는 TeamTalk 사람이 휴지통에서 직접 — 누가 지웠는지 보이게)
//   구글 휴지통에서 복원 → TeamTalk 에서도 복원. 단 "구글 때문에" TeamTalk 휴지통에 들어간 파일만
//     (TeamTalk 에서 직접 지웠는데 구글에 못 전했으면 — 예: 만든 사람 구글 연결이 끊김 — 되살리면 안 되니까)
//     TeamTalk 폴더가 휴지통에 있으면 그대로 둠
// 만든 사람마다 구글에 목록을 한 번씩 물어봄. 연결이 끊긴 사람 것은 건너뜀
// 이 파일이 마지막으로 휴지통에 들어간 까닭이 구글이었는지 (활동 기록 detail.from)
async function trashedByGoogle(fileId) {
  const [[last]] = await pool.query("SELECT detail FROM file_activity WHERE file_id = ? AND action = 'delete' ORDER BY id DESC LIMIT 1", [fileId]);
  return typeof last?.detail?.from === 'string' && last.detail.from.startsWith('google_');
}

const MAX_PULL_OWNERS = 20;

export async function pullGoogleChanges() {
  if (!isConfigured()) return { checked: 0, trashed: 0, restored: 0, skipped: 0 };
  const [rows] = await pool.query(
    `SELECT g.file_id AS fileId, g.google_id AS googleId, g.owner_id AS ownerId, g.owner_email AS ownerEmail, f.folder_id AS folderId, f.deleted_at AS deletedAt, f.original_name AS name
       FROM google_files g JOIN files f ON f.id = g.file_id WHERE g.owner_id IS NOT NULL`,
  );
  const result = { checked: 0, trashed: 0, restored: 0, skipped: 0 };
  if (!rows.length) return result;
  const ctx = await loadContext();
  const byOwner = new Map();
  for (const r of rows) {
    if (!byOwner.has(r.ownerId)) byOwner.set(r.ownerId, []);
    byOwner.get(r.ownerId).push(r);
  }
  let owners = 0;
  for (const [ownerId, all] of byOwner) {
    // Workers 무료: 요청 하나에 바깥 요청 50개 → 만든 사람 20명까지만 (사람마다 출입증 1 + 목록 1~)
    if (owners >= MAX_PULL_OWNERS) {
      result.skipped += all.length;
      continue;
    }
    owners += 1;
    // 지금 연결한 구글 계정과 다른 계정으로 만든 문서는 확인할 수 없음 (그 계정 목록에 없다고 지운 것으로 보면 안 됨)
    const now = (await getAccount(ownerId))?.email;
    const list = all.filter((r) => !r.ownerEmail || (now && lower(now) === r.ownerEmail));
    result.skipped += all.length - list.length;
    if (!list.length) continue;
    let state;
    try {
      state = await gdrive.listAppFiles(ownerId);
    } catch (err) {
      result.skipped += list.length; // 연결이 끊겼거나 구글 오류 → 다음 차례에
      console.error('[google pull]', ownerId, err.code ?? err.message);
      continue;
    }
    for (const r of list) {
      result.checked += 1;
      const g = state.get(r.googleId);
      const goneInGoogle = !g || g.trashed;
      const hidden = folderHidden(ctx, r.folderId);
      if (goneInGoogle && !r.deletedAt && !hidden) {
        await pool.query(`UPDATE files SET deleted_at = ${NOW}, deleted_by = ? WHERE id = ? AND deleted_at IS NULL`, [ownerId, r.fileId]);
        await logActivity(ownerId, 'delete', { fileId: r.fileId, folderId: r.folderId, detail: { name: r.name, from: g ? 'google_trash' : 'google_delete' } });
        result.trashed += 1;
      } else if (!goneInGoogle && r.deletedAt && !hidden && (await trashedByGoogle(r.fileId))) {
        await pool.query('UPDATE files SET deleted_at = NULL, deleted_by = NULL WHERE id = ?', [r.fileId]);
        await logActivity(ownerId, 'restore', { fileId: r.fileId, folderId: r.folderId, detail: { name: r.name, from: 'google_restore' } });
        result.restored += 1;
      }
    }
  }
  if (result.trashed || result.restored) await getIo().emit('drive:changed', {});
  return result;
}

// 이름을 바꾸면 구글 쪽 이름도 (실패해도 TeamTalk 이름은 바뀐 채로)
export async function renameInGoogle(fileId, name) {
  const g = await googleRow(fileId);
  if (!g?.ownerId) return;
  const base = stripGoogleExt(name);
  await gdrive.renameFile(g.ownerId, g.googleId, base).catch((err) => console.error('[google rename]', fileId, err.code ?? err.message));
}

// 내려받기: 구글 문서 → 오피스 파일(docx·xlsx·pptx)로 바꿔 그대로 흘려보냄 (만든 사람의 구글 연결로)
// 구글에서 이 문서를 볼 수 있는 사람(공유받았거나 링크 공유)·관리자만
export async function exportGoogleFile(user, file) {
  if (!isConfigured()) throw notConfigured();
  const g = await googleRow(file.id);
  if (!g) throw new DriveError(404, '구글 문서 정보를 찾을 수 없어요.');
  if (g.ownerId !== user.id && !isAdmin(user)) {
    const emails = await emailsOf(user.id);
    const perms = await asOwner(g, (ownerId) => gdrive.listPermissions(ownerId, g.googleId));
    if (!emails.some((email) => roleOf(perms, email))) {
      throw googleError(403, `${g.ownerName ?? '만든 사람'}님이 아직 이 문서를 공유하지 않았어요. 공유를 요청해 주세요.`, 'google_not_shared');
    }
  }
  const meta = GOOGLE_KINDS[g.kind];
  const res = await asOwner(g, (ownerId) => gdrive.exportFile(ownerId, g.googleId, meta.exportMime));
  const name = `${stripGoogleExt(file.name)}.${meta.exportExt}`;
  return new Response(res.body, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  });
}
