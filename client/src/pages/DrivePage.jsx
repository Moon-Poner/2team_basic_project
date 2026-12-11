import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { syncPending } from '../bot/botIndex.js';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/useAuth.js';
import { socket } from '../lib/socket.js';
import { driveApi, downloadFile, rankOf, uploadToFolder } from '../lib/drive.js';
import Explorer from '../components/drive/Explorer.jsx';
import TrashView from '../components/drive/TrashView.jsx';
import NameDialog from '../components/drive/NameDialog.jsx';
import NewFileDialog from '../components/drive/NewFileDialog.jsx';
import { makeBlankFile, NEW_FILE_KINDS } from '../lib/newFile.js';
import { api } from '../lib/api.js';
import { DRIVE_CONNECT_RESULT, refreshGoogleStatus } from '../google/googleCalendar.js';
import MoveDialog from '../components/drive/MoveDialog.jsx';
import ContextMenu from '../components/common/ContextMenu.jsx';
import Dialog from '../components/common/Dialog.jsx';
import PermissionDialog from '../components/drive/PermissionDialog.jsx';
import EmptyState from '../editors/EmptyState.jsx';
import EditorArea, { DRAG_FILE } from '../editors/EditorArea.jsx';
import { FileIcon, Glyph } from '../components/drive/DriveIcon.jsx';
import { displayName } from '../lib/fileKind.js';
import FileViewer from '../editors/FileViewer.jsx';
import { TRASH_TAB, fileTab, useEditorLayout } from '../editors/useEditorLayout.js';
import { MOD, SAVE, SPLIT_RIGHT, TAB_JUMP, TAB_NEXT } from '../editors/shortcuts.js';
import ShortcutsDialog, { Keys } from '../editors/ShortcutsDialog.jsx';

// 공유 드라이브 (VS Code 처럼): 왼쪽 = 폴더·파일 탐색기, 가운데 = 연 파일 (탭, 나란히 나누기)
// 주소: /drive (맨 위) · /drive/:folderId (고른 폴더) · ?file=ID (그 파일 열기) · /drive/trash (휴지통 탭 열기)
const readJson = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback;
  } catch {
    return fallback;
  }
};
const writeJson = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 저장 못 해도 화면은 동작
  }
};

export default function DrivePage({ trash = false }) {
  const { folderId: param } = useParams();
  const invalid = !trash && param !== undefined && !/^[1-9]\d*$/.test(param);
  const selectedFolderId = trash || !param || invalid ? null : Number(param);
  const [searchParams, setSearchParams] = useSearchParams();
  const { token, user } = useAuth();
  const navigate = useNavigate();
  const uid = user?.id ?? 'anon';

  const [layout, dispatch] = useEditorLayout(`drive.layout.${uid}`);
  const [tree, setTree] = useState(null); // 내가 볼 수 있는 폴더 [{ id, parentId, name, locked, level }] (null = 아직)
  const [canCreateRoot, setCanCreateRoot] = useState(false);
  const [folderData, setFolderData] = useState(() => new Map()); // 폴더 id → { files, myLevel, v } 또는 { error, v }
  const [toggled, setToggled] = useState(() => {
    // 사람이 직접 펼치거나 접은 폴더. 저장값이 깨졌으면(배열이 아님) 무시
    const saved = readJson(`drive.tree.${uid}`, []);
    return new Map(Array.isArray(saved) ? saved.filter((e) => Array.isArray(e) && e.length === 2) : []);
  });
  const [sidebarWidth, setSidebarWidth] = useState(() => readJson(`drive.sidebar.${uid}`, 280));
  const [reloadKey, setReloadKey] = useState(0);
  const [notice, setNotice] = useState('');
  const [newMenu, setNewMenu] = useState(null); // 탐색기 위 ＋ 메뉴 자리 { kind: 'new', x, y, … }
  const openHeaderMenu = (e, kind) => {
    const r = e.currentTarget.getBoundingClientRect();
    setNewMenu({ kind, x: r.right, y: r.bottom + 4, aboveY: r.top - 4, alignRight: true });
  };
  const [dirtyKeys, setDirtyKeys] = useState(() => new Set()); // 저장 안 한 탭 key ('f12' …)
  const [menu, setMenu] = useState(null); // { anchor, item }
  const [dialog, setDialog] = useState(null);
  const [showKeys, setShowKeys] = useState(false); // 단축키 보기 창 (⌨ 버튼 · ? 키)
  const [upload, setUpload] = useState(null); // { count, progress }
  const [drawer, setDrawer] = useState(false); // 휴대폰: 파일을 연 상태에서 탐색기 열기
  const fileInputRef = useRef(null);
  const [uploadTarget, setUploadTarget] = useState(null); // ⬆ 로 고른 파일을 올릴 폴더
  const inflight = useRef(new Set());

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);
  const closeMenu = useCallback(() => setMenu(null), []);

  useEffect(() => writeJson(`drive.tree.${uid}`, [...toggled]), [uid, toggled]);
  useEffect(() => writeJson(`drive.sidebar.${uid}`, sidebarWidth), [uid, sidebarWidth]);

  // ── 폴더 나무 ──
  useEffect(() => {
    let stale = false; // 더 새 요청이 나가면 이 응답은 버림 (늦게 온 예전 나무가 새 나무를 덮지 않게)
    driveApi
      .tree(token)
      .then((d) => {
        if (stale) return;
        setTree(d.folders);
        setCanCreateRoot(d.canCreateRoot);
      })
      .catch((err) => !stale && setNotice(`폴더 목록을 불러오지 못했어요. (${err.message})`));
    return () => {
      stale = true;
    };
  }, [token, reloadKey]);

  const folderById = useMemo(() => new Map((tree ?? []).map((f) => [f.id, f])), [tree]);
  const ancestorsOf = useCallback(
    (id) => {
      const ids = [];
      const seen = new Set();
      for (let cur = folderById.get(id); cur && !seen.has(cur.id); cur = folderById.get(cur.parentId)) {
        seen.add(cur.id);
        ids.push(cur.id);
      }
      return ids; // 자기 자신부터 위로
    },
    [folderById],
  );
  const pathName = (folderId) =>
    ancestorsOf(folderId)
      .reverse()
      .map((id) => folderById.get(id)?.name)
      .join(' › ');

  // 펼침: 직접 펼치거나 접은 것이 우선, 아니면 고른 폴더까지의 경로는 펼쳐 둔다
  const revealed = useMemo(() => new Set(selectedFolderId ? ancestorsOf(selectedFolderId) : []), [selectedFolderId, ancestorsOf]);
  const isOpen = useCallback((id) => toggled.get(id) ?? revealed.has(id), [toggled, revealed]);
  const setOpen = useCallback((id, open) => setToggled((prev) => new Map(prev).set(id, open)), []);

  // ── 폴더 안 파일: 펼친 폴더 + 열린 탭의 폴더만 받아 온다 ──
  const tabFolderIds = layout.groups.flatMap((g) => g.tabs.filter((t) => t.kind === 'file').map((t) => t.folderId));
  // ?file=ID 로 왔으면 그 폴더가 접혀 있어도 내용을 받아야 파일을 찾을 수 있음
  const wantFile = Number(searchParams.get('file')) || null;

  // 구글 허락 화면에서 돌아왔을 때 (?google=connected 등): 결과를 알리고 연결 상태를 새로 받음 (?file= 은 남겨 파일이 열리게)
  const googleResult = searchParams.get('google');
  useEffect(() => {
    if (!googleResult) return;
    queueMicrotask(() => setNotice(DRIVE_CONNECT_RESULT[googleResult] ?? DRIVE_CONNECT_RESULT.error));
    refreshGoogleStatus(token);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('google');
        return next;
      },
      { replace: true },
    );
  }, [googleResult, token, setSearchParams]);
  const wantFolder = wantFile && selectedFolderId ? [selectedFolderId] : [];
  const neededKey = [...new Set([...(tree ?? []).filter((f) => isOpen(f.id)).map((f) => f.id), ...tabFolderIds, ...wantFolder])]
    .sort((a, b) => a - b)
    .join(',');
  useEffect(() => {
    const ids = neededKey ? neededKey.split(',').map(Number) : [];
    for (const id of ids) {
      const have = folderData.get(id);
      const tag = `${id}:${reloadKey}`;
      if ((have && have.v >= reloadKey) || inflight.current.has(tag)) continue;
      inflight.current.add(tag);
      const put = (value) => setFolderData((m) => ((m.get(id)?.v ?? -1) > reloadKey ? m : new Map(m).set(id, { ...value, v: reloadKey })));
      driveApi
        .contents(id, token)
        .then((r) => put({ files: r.files, myLevel: r.myLevel }))
        .catch((err) => put({ error: err.status === 404 ? '볼 수 없는 폴더예요.' : err.message }))
        .finally(() => inflight.current.delete(tag));
    }
  }, [neededKey, reloadKey, token, folderData]);

  // 봇이 아직 못 읽은 파일 중 내가 편집 권한이 있는 것을 뒤에서 읽어 보냄 (드라이브를 열 때 한 번)
  useEffect(() => {
    if (token) syncPending(token);
  }, [token]);

  // 누가 드라이브를 바꾸면(올리기·이름 바꾸기·저장 …) 다시 불러온다
  useEffect(() => {
    socket.on('drive:changed', reload);
    return () => socket.off('drive:changed', reload);
  }, [reload]);

  // 파일을 끌어다 놓을 곳(폴더 줄)이 아닌 데에 놓으면 브라우저가 파일을 열어 앱을 벗어나는 것 막기
  // (폴더 줄은 자기가 먼저 처리하고 위로 올려 보내지 않음)
  useEffect(() => {
    const isFileDrag = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
    const onDragOver = (e) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'none';
    };
    const onDrop = (e) => isFileDrag(e) && e.preventDefault();
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  // /drive/trash 로 오면 휴지통 탭을 열고 주소는 /drive 로
  useEffect(() => {
    if (!trash) return;
    dispatch({ type: 'open', tab: TRASH_TAB });
    navigate('/drive', { replace: true });
  }, [trash, dispatch, navigate]);

  // ?file=ID → 고른 폴더에서 그 파일을 찾아 연다 (채팅의 파일 카드 등에서 오는 주소)
  const selectedData = selectedFolderId ? folderData.get(selectedFolderId) : null;
  useEffect(() => {
    if (!wantFile || !selectedData) return;
    const file = selectedData.files?.find((f) => f.id === wantFile);
    if (file) dispatch({ type: 'open', tab: fileTab(file) });
    else queueMicrotask(() => setNotice('그 파일을 찾을 수 없어요. 옮겨졌거나 지워졌거나, 볼 권한이 없어요.')); // 알림만 (주소는 아래에서 비움)
    setSearchParams({}, { replace: true });
  }, [wantFile, selectedData, dispatch, setSearchParams]);

  // ── 요청 도우미 ──
  const run = async (request, doneText = '') => {
    try {
      const result = await request();
      setNotice(typeof doneText === 'function' ? doneText(result) : doneText); // 결과에 따라 문구가 달라질 때는 함수로
      reload();
      return null;
    } catch (err) {
      return err.message;
    }
  };
  const runAndShow = async (request, doneText) => {
    const message = await run(request, doneText);
    if (message) setNotice(message);
  };

  const folderRank = (id) => rankOf(folderById.get(id)?.level);
  const canUploadTo = (id) => id !== null && folderRank(id) >= 2;

  const startUpload = async (folderId, fileList) => {
    const files = [...fileList];
    if (!files.length || !canUploadTo(folderId)) return;
    if (upload) {
      setNotice('지금 올리는 중이에요. 끝난 뒤 다시 해 주세요.');
      return;
    }
    setUpload({ count: files.length, progress: 0 });
    try {
      const result = await uploadToFolder(folderId, files, token, (progress) => setUpload({ count: files.length, progress }));
      setNotice(`${folderById.get(folderId)?.name ?? '폴더'}에 ${result.files.length}개 올렸어요.`);
      setOpen(folderId, true);
      reload();
    } catch (err) {
      setNotice(err.message);
    } finally {
      setUpload(null);
    }
  };
  const pickUpload = (folderId) => {
    setUploadTarget(folderId);
    fileInputRef.current?.click();
  };

  const download = (file) => downloadFile(file, token).catch((err) => setNotice(err.message));

  const openFile = (file, { toSide = false } = {}) => {
    const tab = fileTab(file);
    const wide = window.matchMedia('(min-width: 768px)').matches; // 휴대폰은 칸 하나만
    dispatch(toSide && wide ? { type: 'openToSide', tab } : { type: 'open', tab });
    if (file.folderId !== selectedFolderId) navigate(`/drive/${file.folderId}`, { replace: true });
    setDrawer(false);
  };
  // 새 파일 만들기: 빈 파일을 올리기로 넣고 바로 편집 탭으로 연다. 실패하면 오류 문구를 돌려줌 (창에 표시)
  const createFile = async (folderId, kind, name) => {
    if (!canUploadTo(folderId)) return '이 폴더에 파일을 만들 권한이 없어요 (편집 권한 필요).';
    try {
      const googleKind = NEW_FILE_KINDS.find((k) => k.key === kind)?.google;
      // 구글 문서는 서버가 구글에 만들고 폴더에 넣음 / 나머지는 빈 파일을 브라우저에서 만들어 올리기
      const made = googleKind
        ? (await api(`/drive/folders/${folderId}/google`, { method: 'POST', token, body: { kind: googleKind, name } })).file
        : (await uploadToFolder(folderId, [await makeBlankFile(kind, name)], token)).files?.[0];
      if (!made) return '파일을 만들지 못했어요.';
      setOpen(folderId, true);
      reload();
      openFile({ id: made.id, name: made.name, size: made.size, folderId, updatedAt: new Date().toISOString() });
      setNotice(`"${made.name}"을(를) 만들었어요.`);
      setDialog(null);
      return null;
    } catch (err) {
      return err.message;
    }
  };

  // 모두 복원 · 휴지통 비우기: 서버가 한 번에 15개씩 → 남은 게 없을 때까지 다시 부름 (끝없이 돌지 않게 최대 40번)
  const bulkTrash = async (call) => {
    let done = 0;
    let failed = 0;
    for (let i = 0; i < 40; i += 1) {
      const r = await call(token);
      done += r.done;
      failed += r.failed;
      if (!r.remaining || !r.done) break;
    }
    return { done, failed };
  };
  const bulkText = (verb) => ({ done, failed }) =>
    failed ? `${done}개를 ${verb}했어요. ${failed}개는 하지 못했어요 (이름이 겹치거나 권한이 없음).` : done ? `${done}개를 ${verb}했어요.` : `${verb}할 항목이 없어요.`;

  const openTrash = () => {
    dispatch({ type: 'open', tab: TRASH_TAB });
    setDrawer(false);
  };

  // 지금 보고 있는 파일 (트리에서 강조)
  const activeGroup = layout.groups.find((g) => g.id === layout.activeGroup);
  const activeTab = activeGroup?.tabs.find((t) => t.key === activeGroup.active);
  const activeFileId = activeTab?.kind === 'file' ? activeTab.fileId : null;
  const hasTabs = layout.groups.some((g) => g.tabs.length);

  // ── 메뉴 ──
  const openMenu = (e, item) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'contextmenu' && (e.clientX || e.clientY)) {
      setMenu({ item, anchor: { x: e.clientX, y: e.clientY } });
    } else {
      const r = e.currentTarget.getBoundingClientRect();
      setMenu({ item, anchor: { x: r.right, y: r.bottom + 4, aboveY: r.top - 4, alignRight: true } });
    }
  };
  const menuAction = (fn) => () => {
    setMenu(null);
    fn();
  };
  const itemRank = (item) => folderRank(item.kind === 'folder' ? item.id : item.folderId);

  // 저장 안 한 탭이 걸려 있으면 휴지통으로 옮기지 않는다 (탭이 닫히면서 고친 내용이 사라지므로)
  const UNSAVED_BLOCK = '저장하지 않은 탭이 있어요. 먼저 저장하거나 닫은 뒤 휴지통으로 옮겨 주세요.';
  const hasDirtyTab = (match) => layout.groups.some((g) => g.tabs.some((t) => t.kind === 'file' && dirtyKeys.has(t.key) && match(t)));

  // 폴더를 휴지통으로 → 그 아래 파일 탭은 닫는다
  const trashFolder = async (folder) => {
    const inside = new Set((tree ?? []).filter((f) => ancestorsOf(f.id).includes(folder.id)).map((f) => f.id));
    if (hasDirtyTab((t) => inside.has(t.folderId))) return setNotice(UNSAVED_BLOCK);
    const message = await run(() => driveApi.trashFolder(folder.id, token), `"${folder.name}"을(를) 휴지통으로 옮겼어요.`);
    if (message) return setNotice(message);
    for (const g of layout.groups) for (const t of g.tabs) if (t.kind === 'file' && inside.has(t.folderId)) dispatch({ type: 'closeFile', fileId: t.fileId });
    if (inside.has(selectedFolderId)) navigate('/drive', { replace: true });
  };
  const trashFile = async (file) => {
    if (hasDirtyTab((t) => t.fileId === file.id)) return setNotice(UNSAVED_BLOCK);
    const message = await run(() => driveApi.trashFile(file.id, token), `"${file.name}"을(를) 휴지통으로 옮겼어요.`);
    if (message) return setNotice(message);
    dispatch({ type: 'closeFile', fileId: file.id });
  };

  // ── 탭 내용 ──
  const tabInfo = (tab) => {
    if (tab.kind === 'trash') return { label: '휴지통', icon: <Glyph name="trash" size={14} /> };
    const data = folderData.get(tab.folderId);
    const file = data?.files?.find((f) => f.id === tab.fileId);
    const name = file?.name ?? tab.name;
    return { label: displayName(name), icon: <FileIcon name={name} size={14} />, title: `${pathName(tab.folderId)} › ${name}`, missing: Boolean(data && !file) };
  };
  const renderTab = (tab, { focused, visible, onDirtyChange }) => {
    if (tab.kind === 'trash') {
      return (
        <TrashView
          token={token}
          reloadKey={reloadKey}
          onRestore={(item) => runAndShow(() => driveApi.restore(`${item.kind}s`, item.id, token), `"${item.name}"을(를) 복원했어요.`)}
          onPurge={(item) => setDialog({ type: 'purge', item })}
          onRestoreAll={() => runAndShow(() => bulkTrash(driveApi.restoreAll), bulkText('복원'))}
          onEmpty={(count) => setDialog({ type: 'emptyTrash', count })}
        />
      );
    }
    const data = folderData.get(tab.folderId);
    const found = data?.files?.find((f) => f.id === tab.fileId);
    const dirtyTab = dirtyKeys.has(tab.key);
    // 목록을 받는 중이거나(옮긴 직후 등), 사라졌는데 고치던 중이면 → 열 때의 정보(snap)로 편집기를 그대로 둔다 (내리면 고친 내용이 사라짐)
    const file = found ?? (!data || dirtyTab ? tab.snap : null);
    if (!file && !data) return <p className="muted viewer-message">불러오는 중…</p>;
    if (!file) {
      return (
        <EmptyState icon={<FileIcon name={tab.name} size={30} />} tone="warn" title={displayName(tab.name)} desc="파일을 찾을 수 없어요. 옮겨졌거나 지워졌거나, 볼 권한이 바뀌었어요.">
          <button type="button" className="empty-state-btn" onClick={openTrash}>
            <Glyph name="trash" size={16} />
            휴지통 보기
          </button>
          <button type="button" className="empty-state-btn primary" onClick={() => dispatch({ type: 'closeFile', fileId: tab.fileId })}>
            탭 닫기
          </button>
        </EmptyState>
      );
    }
    const canEdit = found ? rankOf(data.myLevel) >= 2 : dirtyTab; // 모를 때: 고치던 중이면 편집 상태 유지
    // onOpenFile: 편집기에서 새 파일을 만들었을 때 (예: 워드 → 구글 문서 사본) 목록을 새로 받고 그 파일을 탭으로
    const onOpenFile = (made) => {
      reload();
      openFile(made);
    };
    return <FileViewer key={file.id} file={file} canEdit={canEdit} token={token} focused={focused} visible={visible} onDirtyChange={onDirtyChange} gone={Boolean(data && !found)} onOpenFile={onOpenFile} />;
  };

  // ── 왼쪽 칸 너비 조절 ──
  const startSidebarResize = (e) => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const start = e.clientX;
    const base = sidebarWidth;
    const onMove = (ev) => setSidebarWidth(Math.min(520, Math.max(200, base + ev.clientX - start)));
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      window.dispatchEvent(new Event('resize'));
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
  };

  const selectedFolder = selectedFolderId ? folderById.get(selectedFolderId) : null;
  const canNewFolder = selectedFolderId === null ? canCreateRoot : folderRank(selectedFolderId) >= 2;
  const lostFolder = Boolean(tree && selectedFolderId && !selectedFolder); // 주소의 폴더가 없거나 볼 수 없음

  // 연 파일이 없을 때: 회색 바탕에 흐린 아이콘 + 단축키 몇 개 (VS Code 빈 편집기처럼) + 모두 보기 (ShortcutsDialog)
  const emptyHint = (
    <div className="welcome">
      <FileIcon name="빈 파일" size={56} />
      <p className="welcome-title">파일을 고르면 여기에서 열려요</p>
      <dl className="welcome-shortcuts">
        <dt>오른쪽에 나란히 열기</dt>
        <dd>
          <Keys k={`${MOD} + 클릭`} />
        </dd>
        <dt>오른쪽으로 나누기</dt>
        <dd>
          <Keys k={SPLIT_RIGHT} />
        </dd>
        <dt>다음 탭 · 그 번호 탭</dt>
        <dd>
          <Keys k={TAB_NEXT} /> <Keys k={TAB_JUMP} />
        </dd>
        <dt>저장</dt>
        <dd>
          <Keys k={SAVE} />
        </dd>
      </dl>
      <p className="welcome-tip">탭이나 파일을 칸 끝으로 끌면 새 칸 · 컴퓨터 파일을 폴더에 끌어 놓으면 올리기</p>
      <button type="button" className="link-button welcome-more" onClick={() => setShowKeys(true)}>
        단축키 모두 보기 <Keys k="?" />
      </button>
    </div>
  );

  return (
    // 좁은 화면: 연 파일이 없으면 탐색기가 화면 전체(show-explorer), 파일을 연 채 ☰ 로 열면 왼쪽 서랍(drawer-open, 바깥을 누르면 닫힘)
    <div className={`drive-layout ${!hasTabs ? 'show-explorer' : ''} ${drawer && hasTabs ? 'drawer-open' : ''}`}>
      {drawer && hasTabs && <div className="drive-drawer-backdrop" onClick={() => setDrawer(false)} aria-hidden="true" />}
      <aside className="drive-sidebar" style={{ width: sidebarWidth }} aria-label="탐색기">
        <div className="explorer-header">
          {/* 제목을 누르면 맨 위로 (폴더 선택 해제 → 관리자는 맨 위에 새 폴더) */}
          <button type="button" className={`explorer-title ${selectedFolderId === null ? 'active' : ''}`} onClick={() => navigate('/drive')} title="맨 위로 (폴더 선택 해제)">
            드라이브
          </button>
          <div className="explorer-actions">
            {/* ＋ 하나 → 새 폴더 · 새 파일 · 파일 올리기 (지금 고른 폴더에) */}
            <button type="button" title="새로 만들기" aria-label="새로 만들기" aria-haspopup="menu" onClick={(e) => openHeaderMenu(e, 'new')}>
              <Glyph name="add" size={20} />
            </button>
            <button type="button" title="새로 고침" aria-label="새로 고침" onClick={reload}>
              <Glyph name="refresh" size={19} />
            </button>
            <button type="button" title="모두 접기" aria-label="모두 접기" onClick={() => setToggled(new Map((tree ?? []).map((f) => [f.id, false])))}>
              <Glyph name="collapse" size={19} />
            </button>
            <button type="button" className="hide-sm" title="단축키 (?)" aria-label="단축키 보기" onClick={() => setShowKeys(true)}>
              <KeyboardIcon />
            </button>
          </div>
        </div>

        {upload && (
          <div className="upload-bar" role="status">
            <span>{upload.count}개 올리는 중… {Math.round(upload.progress * 100)}%</span>
            <div className="upload-track">
              <div className="upload-fill" style={{ width: `${upload.progress * 100}%` }} />
            </div>
          </div>
        )}
        {notice && (
          <p className="drive-notice" role="status">
            {notice} <button type="button" className="link-button" onClick={() => setNotice('')}>닫기</button>
          </p>
        )}
        {invalid && <p className="form-error drive-notice">잘못된 주소예요.</p>}
        {lostFolder && <p className="form-error drive-notice">그 폴더를 찾을 수 없어요 (지워졌거나 볼 권한이 없어요).</p>}

        {/* 목록의 빈 곳을 눌러도 폴더 선택이 풀림 (맨 위로) */}
        <div
          className="explorer-scroll"
          onClick={(e) => {
            if (e.target === e.currentTarget && selectedFolderId !== null) navigate('/drive');
          }}
        >
          {!tree && <p className="muted tree-note">불러오는 중…</p>}
          {tree && !tree.length && <p className="muted tree-note">볼 수 있는 폴더가 없어요. 관리자에게 권한을 요청하세요.</p>}
          {tree && (
            <Explorer
              folders={tree}
              folderData={folderData}
              isOpen={isOpen}
              onToggle={setOpen}
              selectedFolderId={selectedFolderId}
              activeFileId={activeFileId}
              onSelectFolder={(id) => id !== selectedFolderId && navigate(`/drive/${id}`)}
              onOpenFile={openFile}
              onFolderMenu={(e, f) => openMenu(e, { ...f, kind: 'folder' })}
              onFileMenu={(e, f) => openMenu(e, { ...f, kind: 'file' })}
              canUploadTo={canUploadTo}
              onUploadDrop={startUpload}
              onUploadDenied={() => setNotice('그 폴더에는 올릴 권한이 없어요.')}
              dragFileType={DRAG_FILE}
              toTab={fileTab}
            />
          )}
        </div>
        <button type="button" className={`tree-root trash-link ${activeTab?.kind === 'trash' ? 'active' : ''}`} onClick={openTrash}>
          <Glyph name="trash" /> 휴지통
        </button>
      </aside>
      <div className="sidebar-splitter" role="separator" aria-orientation="vertical" aria-label="탐색기 너비 조절" onPointerDown={startSidebarResize} />

      <main className="drive-main">
        <EditorArea
          layout={layout}
          dispatch={dispatch}
          renderTab={renderTab}
          tabInfo={tabInfo}
          onNotice={setNotice}
          onDirtyKeysChange={setDirtyKeys}
          onShowShortcuts={() => setShowKeys(true)}
          emptyHint={emptyHint}
          leftSlot={
            <button type="button" className="tab-bar-button only-sm" aria-label="탐색기 열기" onClick={() => setDrawer(true)}><Glyph name="menu" size={20} /></button>
          }
        />
        {notice && (
          <p className="drive-notice drive-notice-float" role="status">
            {notice} <button type="button" className="link-button" onClick={() => setNotice('')}>닫기</button>
          </p>
        )}
      </main>
      {showKeys && <ShortcutsDialog onClose={() => setShowKeys(false)} />}

      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          startUpload(uploadTarget, e.target.files);
          e.target.value = '';
        }}
      />

      {newMenu?.kind === 'new' && (
        <ContextMenu anchor={newMenu} onClose={() => setNewMenu(null)} label="새로 만들기">
          <div className="new-menu-where" role="none">{selectedFolder ? `${selectedFolder.name}에` : '맨 위에'}</div>
          <button
            type="button"
            role="menuitem"
            disabled={!canNewFolder}
            title={canNewFolder ? '' : '여기에 폴더를 만들 권한이 없어요'}
            onClick={() => {
              setNewMenu(null);
              setDialog({ type: 'newFolder', parentId: selectedFolderId });
            }}
          >
            <Glyph name="newFolder" size={18} /> 새 폴더
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!canUploadTo(selectedFolderId)}
            title={canUploadTo(selectedFolderId) ? '' : '파일을 만들 폴더를 고르세요 (편집 권한 필요)'}
            onClick={() => {
              setNewMenu(null);
              setDialog({ type: 'newFile', folderId: selectedFolderId });
            }}
          >
            <Glyph name="newFile" size={18} /> 새 파일
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!canUploadTo(selectedFolderId) || Boolean(upload)}
            title={canUploadTo(selectedFolderId) ? '' : '올릴 폴더를 고르세요 (편집 권한 필요)'}
            onClick={() => {
              setNewMenu(null);
              pickUpload(selectedFolderId);
            }}
          >
            <Glyph name="upload" size={18} /> 파일 올리기
          </button>
        </ContextMenu>
      )}
      {menu && (
        <ContextMenu anchor={menu.anchor} onClose={closeMenu} label={`${menu.item.name} 메뉴`}>
          {menu.item.kind === 'folder'
            ? itemRank(menu.item) >= 2 && (
                <>
                  <button type="button" role="menuitem" onClick={menuAction(() => setDialog({ type: 'newFolder', parentId: menu.item.id }))}><Glyph name="newFolder" size={18} /> 새 폴더</button>
                  <button type="button" role="menuitem" onClick={menuAction(() => setDialog({ type: 'newFile', folderId: menu.item.id }))}><Glyph name="newFile" size={18} /> 새 파일</button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenu(null);
                      pickUpload(menu.item.id);
                    }}
                  >
                    <Glyph name="upload" size={18} /> 파일 올리기
                  </button>
                </>
              )
            : (
                <>
                  <button type="button" role="menuitem" onClick={menuAction(() => openFile(menu.item))}><Glyph name="open" size={18} /> 열기</button>
                  <button type="button" role="menuitem" className="hide-sm" onClick={menuAction(() => openFile(menu.item, { toSide: true }))}><Glyph name="splitRight" size={18} /> 오른쪽에 나란히 열기</button>
                  <button type="button" role="menuitem" onClick={menuAction(() => download(menu.item))}><Glyph name="download" size={18} /> 내려받기</button>
                </>
              )}
          {itemRank(menu.item) >= 2 && (
            <>
              <button type="button" role="menuitem" onClick={menuAction(() => setDialog({ type: 'rename', item: menu.item }))}><Glyph name="rename" size={18} /> 이름 바꾸기</button>
              <button type="button" role="menuitem" onClick={menuAction(() => setDialog({ type: 'move', item: menu.item }))}><Glyph name="move" size={18} /> 옮기기</button>
            </>
          )}
          {menu.item.kind === 'folder' && itemRank(menu.item) >= 3 && (
            <button type="button" role="menuitem" onClick={menuAction(() => setDialog({ type: 'permissions', folderId: menu.item.id }))}><Glyph name="permission" size={18} /> 권한 설정</button>
          )}
          {itemRank(menu.item) >= 2 && (
            <button
              type="button"
              role="menuitem"
              className="danger"
              onClick={menuAction(() => (menu.item.kind === 'folder' ? trashFolder(menu.item) : trashFile(menu.item)))}
            >
              <Glyph name="trash" size={18} /> 휴지통으로
            </button>
          )}
          {menu.item.kind === 'folder' && itemRank(menu.item) < 2 && <p className="menu-note muted">보기 권한만 있어요</p>}
        </ContextMenu>
      )}

      {dialog?.type === 'newFolder' && (
        <NameDialog
          title={dialog.parentId === null ? '새 폴더 (맨 위)' : `새 폴더 — ${folderById.get(dialog.parentId)?.name ?? ''}`}
          maxLength={100}
          submitLabel="만들기"
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            const message = await run(() => driveApi.createFolder(dialog.parentId, name, token));
            if (!message) {
              if (dialog.parentId !== null) setOpen(dialog.parentId, true);
              setDialog(null);
            }
            return message;
          }}
        />
      )}
      {dialog?.type === 'newFile' && (
        <NewFileDialog
          folderId={dialog.folderId}
          folderName={folderById.get(dialog.folderId)?.name ?? ''}
          takenNames={(folderData.get(dialog.folderId)?.files ?? []).map((f) => f.name)}
          onClose={() => setDialog(null)}
          onCreate={(kind, name) => createFile(dialog.folderId, kind, name)}
        />
      )}
      {dialog?.type === 'rename' && (
        <NameDialog
          title="이름 바꾸기"
          initial={dialog.item.name}
          maxLength={dialog.item.kind === 'folder' ? 100 : 255}
          submitLabel="바꾸기"
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            const { item } = dialog;
            const message = await run(() =>
              item.kind === 'folder' ? driveApi.updateFolder(item.id, { name }, token) : driveApi.updateFile(item.id, { name }, token),
            );
            if (!message) {
              if (item.kind === 'file') dispatch({ type: 'updateFile', fileId: item.id, patch: { name } });
              setDialog(null);
            }
            return message;
          }}
        />
      )}
      {dialog?.type === 'move' && (
        <MoveDialog
          item={dialog.item}
          folders={tree ?? []}
          canRoot={canCreateRoot}
          onClose={() => setDialog(null)}
          onSubmit={async (target) => {
            const { item } = dialog;
            const message = await run(
              () =>
                item.kind === 'folder'
                  ? driveApi.updateFolder(item.id, { parentId: target }, token)
                  : driveApi.updateFile(item.id, { folderId: target }, token),
              `"${item.name}"을(를) 옮겼어요.`,
            );
            if (!message) {
              if (item.kind === 'file') dispatch({ type: 'updateFile', fileId: item.id, patch: { folderId: target } });
              if (target !== null) setOpen(target, true);
              setDialog(null);
            }
            return message;
          }}
        />
      )}
      {dialog?.type === 'permissions' && (
        <PermissionDialog
          folderId={dialog.folderId}
          token={token}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            setNotice('권한을 저장했어요.');
            reload();
          }}
        />
      )}
      {dialog?.type === 'emptyTrash' && (
        <Dialog title="휴지통 비우기" onClose={() => setDialog(null)}>
          <p>
            휴지통의 <strong>{dialog.count}개</strong>를 모두 영구 삭제할까요? 폴더는 안에 든 것까지 지워지고, 구글 문서는 구글에서도 지워져요.
            <br />
            <span className="form-error">되돌릴 수 없어요.</span>
          </p>
          <div className="dialog-buttons">
            <button type="button" onClick={() => setDialog(null)}>취소</button>
            <button
              type="button"
              className="danger-fill"
              onClick={async () => {
                setDialog(null);
                await runAndShow(() => bulkTrash(driveApi.emptyTrash), bulkText('영구 삭제'));
              }}
            >
              모두 영구 삭제
            </button>
          </div>
        </Dialog>
      )}
      {dialog?.type === 'purge' && (
        <Dialog title="영구 삭제" onClose={() => setDialog(null)}>
          <p>
            <strong>{dialog.item.name}</strong>
            {dialog.item.kind === 'folder' ? ' 폴더와 그 안의 모든 폴더·파일' : ''}을(를) 영구 삭제할까요?
            <br />
            <span className="form-error">되돌릴 수 없어요.</span>
          </p>
          <div className="dialog-buttons">
            <button type="button" onClick={() => setDialog(null)}>취소</button>
            <button
              type="button"
              className="danger-fill"
              onClick={async () => {
                const { item } = dialog;
                setDialog(null);
                await runAndShow(() => driveApi.purge(`${item.kind}s`, item.id, token), `"${item.name}"을(를) 영구 삭제했어요.`);
              }}
            >
              영구 삭제
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

// 단축키 "⌘ + Shift + \\" → 키 모양 상자들 (빈 편집 칸 안내용)
// 단축키 버튼 아이콘 (키보드)
function KeyboardIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.5" y="6" width="19" height="12" rx="2.5" />
      <path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M7.5 14h9" />
    </svg>
  );
}
