import { useCallback, useEffect, useRef, useState } from 'react';
import { Glyph } from '../components/drive/DriveIcon.jsx';
import ContextMenu from '../components/common/ContextMenu.jsx';
import Dialog from '../components/common/Dialog.jsx';
import { SPLIT_DOWN, SPLIT_RIGHT, isHelpKey, isSaveKey, isSplitKey, paneStepKey, tabNumberKey, tabStepKey } from './shortcuts.js';
import { setUnsavedCount } from './unsaved.js';
import { MAX_GROUPS, computeRects, leaves, sizesAt } from './useEditorLayout.js';

// [편집기 시험판 A] 가운데 편집 영역 (VS Code 처럼)
// - 칸(group)을 좌우·위아래로 최대 6개까지. 칸마다 탭 여러 개
// - 나누기: 탭 바의 ▥(오른쪽)·▤(아래) 버튼, Ctrl+\ (오른쪽), Ctrl+Shift+\ (아래),
//   탭이나 왼쪽 트리의 파일을 칸의 위·아래·왼쪽·오른쪽 끝으로 끌어다 놓기
// - 칸 사이 경계선을 끌어 너비·높이 조절
// - 탭 옮기기 (브라우저 탭처럼): Alt+` · Alt+Shift+` (다음 · 이전 탭), Alt+1~8 (그 번호 탭), Alt+9 (마지막 탭)
//   나눈 칸 사이: Alt+[ ] (이전 · 다음 칸). Alt 를 누르고 있으면 탭마다 번호, ? 는 단축키 보기 창 (목록은 shortcuts.js SHORTCUT_GROUPS)
// - 칸은 모두 한 부모 안에 절대 위치로 그린다 → 나누거나 합쳐도 칸이 새로 만들어지지 않아 고치던 내용이 그대로
// - 탭 내용은 닫을 때까지 살려 둔다(숨김) → 다른 탭을 봤다 와도 고치던 내용이 그대로
// renderTab(tab, { groupId, focused, visible, onDirtyChange }) 로 탭 내용을, tabInfo(tab) → { label, icon, title } 로 탭 이름을 받는다
export const DRAG_TAB = 'application/x-drive-tab';
import { DRAG_FILE } from '../lib/drag.js';

export { DRAG_FILE }; // 드라이브 파일 끌기 (가운데 칸에 놓으면 열기, 채팅방에 놓으면 공유) — 정의는 lib/drag.js 한 곳
// 끌어다 놓을 때 칸 끝 → 그쪽에 새 칸 (안내 글자)
const SIDES = { right: '오른쪽에 나누기', left: '왼쪽에 나누기', down: '아래에 나누기', up: '위에 나누기' };

// onDirtyKeysChange(Set<탭 key>): 저장 안 한 탭이 바뀔 때 알려 줌 (휴지통·옮기기 전에 확인하는 데 씀)
// onShowShortcuts(): ? 키 → 단축키 보기 창 (창은 부른 쪽이 그림)
export default function EditorArea({ layout, dispatch, renderTab, tabInfo, onNotice, emptyHint, leftSlot, onDirtyKeysChange, onShowShortcuts }) {
  const [dirty, setDirty] = useState({}); // { 'groupId:key': true }
  const [confirm, setConfirm] = useState(null); // { groupId, key } 저장 안 한 탭 닫기 확인
  const [menu, setMenu] = useState(null); // { anchor, groupId, key }
  const [dropHint, setDropHint] = useState(null); // { groupId, zone: 'center' | 'tabs' | 'right' | 'left' | 'down' | 'up' }
  const [altHeld, setAltHeld] = useState(false); // Alt(Option) 를 누르고 있는 동안 지금 칸의 탭 번호를 보여 줌
  const [flash, setFlash] = useState(null); // 단축키로 옮겨 간 칸 (잠깐 테두리로 알려 줌)
  const areaRef = useRef(null);
  const layoutRef = useRef(layout);
  const helpRef = useRef(onShowShortcuts);
  useEffect(() => {
    layoutRef.current = layout;
    helpRef.current = onShowShortcuts;
  });
  const canSplit = layout.groups.length < MAX_GROUPS;

  const dirtyKey = (groupId, key) => `${groupId}:${key}`;
  const setTabDirty = useCallback((groupId, key, value) => {
    setDirty((prev) => {
      const k = dirtyKey(groupId, key);
      if (Boolean(prev[k]) === value) return prev;
      const next = { ...prev };
      if (value) next[k] = true;
      else delete next[k];
      return next;
    });
  }, []);

  // 저장 안 한 탭 목록을 밖에 알림 + 위쪽 메뉴로 떠날 때 물어보게
  const dirtyCbRef = useRef(onDirtyKeysChange);
  useEffect(() => {
    dirtyCbRef.current = onDirtyKeysChange;
  });
  useEffect(() => {
    const keys = Object.keys(dirty);
    setUnsavedCount(keys.length);
    dirtyCbRef.current?.(new Set(keys.map((k) => k.slice(k.indexOf(':') + 1))));
  }, [dirty]);
  useEffect(() => () => setUnsavedCount(0), []);

  const requestClose = (groupId, key) => {
    if (dirty[dirtyKey(groupId, key)]) setConfirm({ groupId, key });
    else close(groupId, key);
  };
  const close = (groupId, key) => {
    setTabDirty(groupId, key, false);
    dispatch({ type: 'close', groupId, key });
  };

  // 칸 안으로 입력 위치를 옮김: 보이는 탭의 글 쓰는 곳 → 없으면 그 칸의 지금 탭 (다시 그린 뒤에)
  //   구글 문서 같은 틀(iframe)에는 넣지 않음: 틀 안의 키는 브라우저가 우리 앱에 주지 않아 단축키로 다시 빠져나올 수 없음
  const focusPane = useCallback((groupId, { flash: showFlash = true } = {}) => {
    requestAnimationFrame(() => {
      const section = areaRef.current?.querySelector(`[data-group="${groupId}"]`);
      if (!section) return;
      const panel = section.querySelector('.tab-panel:not([hidden])');
      const target =
        panel?.querySelector('textarea:not([disabled]), [contenteditable="true"], input:not([type="hidden"]):not([disabled])') ??
        section.querySelector('[role="tab"][aria-selected="true"]') ??
        section;
      target.focus({ preventScroll: true });
    });
    if (showFlash) setFlash({ groupId, at: Date.now() });
  }, []);
  useEffect(() => {
    if (!flash) return undefined;
    const id = setTimeout(() => setFlash(null), 700);
    return () => clearTimeout(id);
  }, [flash]);

  // Ctrl+\ (⌘\) → 지금 탭을 오른쪽에 하나 더, Shift 까지 누르면 아래에
  // ⌘S 는 저장할 탭이 없어도 막는다 (브라우저의 "페이지 저장" 창이 뜨지 않게. 저장은 FileViewer 가 함)
  // Alt+` → 다음 탭 (Shift 면 이전), Alt+1~8 → 그 번호 탭, Alt+9 → 마지막 탭, Alt+[ ] → 이전 · 다음 칸, ? → 단축키 보기
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Alt') setAltHeld(true);
      if (isSaveKey(e)) e.preventDefault();
      const dialogOpen = Boolean(document.querySelector('[role="dialog"]')); // 대화창이 떠 있으면 뒤 화면은 그대로
      if (isSplitKey(e)) {
        e.preventDefault();
        if (dialogOpen) return;
        dispatch({ type: 'split', side: e.shiftKey ? 'down' : 'right' });
        return;
      }
      const number = tabNumberKey(e);
      const tabStep = tabStepKey(e);
      const paneStep = paneStepKey(e);
      // ? 는 편집기 안(표 · 그림 편집기처럼 글 칸이 아닌 곳에서 글자를 받는 경우)에서는 그대로 글자로
      const help = isHelpKey(e) && !(e.target instanceof Element && e.target.closest('.tab-panel'));
      if (!number && !tabStep && !paneStep && !help) return;
      e.preventDefault(); // 맥 Option+숫자가 ¡ 같은 글자로 써지지 않게
      if (dialogOpen) return;
      if (help) return helpRef.current?.();
      const { tree, groups, activeGroup } = layoutRef.current;
      if (tabStep) {
        dispatch({ type: 'stepTab', step: tabStep });
        return focusPane(activeGroup, { flash: false });
      }
      if (number) {
        const tabs = groups.find((g) => g.id === activeGroup)?.tabs ?? [];
        const tab = number === 9 ? tabs[tabs.length - 1] : tabs[number - 1];
        if (!tab) return onNotice?.(`${number}번 탭이 없어요. 지금 열린 탭은 ${tabs.length}개예요.`);
        dispatch({ type: 'activate', groupId: activeGroup, key: tab.key });
        return focusPane(activeGroup, { flash: false });
      }
      const order = leaves(tree);
      if (order.length < 2) return onNotice?.('나눈 칸이 없어요. 탭은 Alt+` 로 옮겨요.');
      const target = order[(order.indexOf(activeGroup) + paneStep + order.length) % order.length];
      dispatch({ type: 'focusGroup', groupId: target });
      focusPane(target);
    };
    const onKeyUp = (e) => e.key === 'Alt' && setAltHeld(false);
    const onBlur = () => setAltHeld(false); // Alt 를 누른 채 다른 창으로 가면 keyup 이 안 옴
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [dispatch, focusPane, onNotice]);

  // 숨겨 두었던 탭이 다시 보이면 편집기들이 크기를 다시 재게 (표·사진 편집기는 숨김 상태에서 크기를 0으로 잼)
  const visibleKey = layout.groups.map((g) => `${g.id}:${g.active}`).join('|') + JSON.stringify(layout.tree);
  useEffect(() => {
    const id = requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    return () => cancelAnimationFrame(id);
  }, [visibleKey]);
  // 커서가 숨겨진 탭의 구글 화면(틀) 안에 남아 있으면 지금 탭으로 꺼냄
  //   (틀 안의 키는 우리 앱에 오지 않아, 그대로 두면 탭을 바꿔도 단축키가 안 먹음)
  useEffect(() => {
    const el = document.activeElement;
    if (el?.tagName === 'IFRAME' && el.closest('.tab-panel[hidden]')) {
      areaRef.current?.querySelector('.editor-group.focused [role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
    }
  }, [visibleKey]);

  // ── 끌어다 놓기 ──
  const dragKind = (e) => {
    const types = [...(e.dataTransfer?.types ?? [])];
    if (types.includes(DRAG_TAB)) return 'tab';
    if (types.includes(DRAG_FILE)) return 'file';
    return null;
  };
  const read = (e, type) => {
    try {
      return JSON.parse(e.dataTransfer.getData(type));
    } catch {
      return null;
    }
  };
  const isDirtyDrag = (data) => data && dirty[dirtyKey(data.groupId, data.key)];

  // 놓을 자리: 탭 바 = 그 칸에, 본문의 위·아래·왼쪽·오른쪽 끝(25%) = 그쪽에 새 칸, 가운데 = 그 칸에
  const zoneOf = (e, area) => {
    if (area !== 'body') return 'tabs';
    if (!canSplit) return 'center';
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    const [side, dist] = Object.entries({ left: x, right: 1 - x, up: y, down: 1 - y }).sort((a, b) => a[1] - b[1])[0];
    return dist < 0.25 ? side : 'center';
  };
  const onGroupDragOver = (e, groupId, area) => {
    if (!dragKind(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const zone = zoneOf(e, area);
    if (dropHint?.groupId !== groupId || dropHint?.zone !== zone) setDropHint({ groupId, zone });
  };
  const onGroupDrop = (e, groupId, area, index) => {
    const kind = dragKind(e);
    if (!kind) return;
    e.preventDefault();
    e.stopPropagation();
    const zone = zoneOf(e, area);
    setDropHint(null);
    if (kind === 'tab') {
      const data = read(e, DRAG_TAB);
      if (!data) return;
      if (data.groupId !== groupId && isDirtyDrag(data)) {
        onNotice?.('저장하지 않은 탭은 다른 칸으로 옮길 수 없어요. 먼저 저장해 주세요.');
        return;
      }
      if (SIDES[zone]) {
        if (isDirtyDrag(data)) return onNotice?.('저장하지 않은 탭은 다른 칸으로 옮길 수 없어요. 먼저 저장해 주세요.');
        dispatch({ type: 'moveToNewGroup', fromGroupId: data.groupId, key: data.key, targetGroupId: groupId, side: zone });
      } else {
        dispatch({ type: 'move', fromGroupId: data.groupId, key: data.key, toGroupId: groupId, index });
      }
    } else {
      const tab = read(e, DRAG_FILE);
      if (!tab) return;
      if (SIDES[zone]) dispatch({ type: 'openToSide', tab, fromGroupId: groupId, side: zone });
      else dispatch({ type: 'open', tab, groupId, index });
    }
  };
  const onGroupDragLeave = (e) => {
    if (!e.currentTarget.contains(e.relatedTarget)) setDropHint(null);
  };

  // ── 칸 크기 조절 (경계선 끌기) ── sp: computeRects 가 준 경계선 하나 (어느 묶음의 몇 번째 칸 사이인지)
  const startResize = (e, sp) => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const area = areaRef.current.getBoundingClientRect();
    const row = sp.dir === 'row';
    const nodePx = row ? area.width * sp.node.w : area.height * sp.node.h;
    const start = row ? e.clientX : e.clientY;
    const base = [...sizesAt(layout.tree, sp.path)];
    const total = base.reduce((a, b) => a + b, 0);
    const i = sp.index;
    const pair = base[i] + base[i + 1];
    const min = Math.min(pair / 2, Math.max(total * 0.05, (total * (row ? 160 : 110)) / nodePx)); // 칸이 너무 작아지지 않게
    const onMove = (ev) => {
      const delta = (((row ? ev.clientX : ev.clientY) - start) / nodePx) * total;
      const first = Math.min(pair - min, Math.max(min, base[i] + delta));
      const sizes = [...base];
      sizes[i] = first;
      sizes[i + 1] = pair - first;
      dispatch({ type: 'resize', path: sp.path, sizes });
    };
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  };

  const { panes, splitters } = computeRects(layout.tree);
  const order = leaves(layout.tree);
  const pct = (v) => `${v * 100}%`;
  const onlyEmpty = layout.groups.length === 1 && layout.groups[0].tabs.length === 0;

  return (
    <div className="editor-area" ref={areaRef} onDragEnd={() => setDropHint(null)}>
      {layout.groups.map((g) => {
        const focusedGroup = layout.activeGroup === g.id;
        const r = panes[g.id] ?? { x: 0, y: 0, w: 1, h: 1 };
        return (
          <div
            key={g.id}
            className={`editor-group-wrap ${focusedGroup ? 'focused' : ''} ${r.x > 0 ? 'has-left' : ''} ${r.y > 0 ? 'has-top' : ''}`}
            style={{ left: pct(r.x), top: pct(r.y), width: pct(r.w), height: pct(r.h) }}
          >
            <section
              className={`editor-group ${focusedGroup ? 'focused' : ''} ${flash?.groupId === g.id ? 'flash' : ''}`}
              data-group={g.id}
              tabIndex={-1}
              aria-label={`편집 칸 ${order.indexOf(g.id) + 1}`}
              onPointerDownCapture={() => dispatch({ type: 'focusGroup', groupId: g.id })}
              onFocusCapture={() => dispatch({ type: 'focusGroup', groupId: g.id })}
            >
              <div
                className={`tab-bar ${dropHint?.groupId === g.id && dropHint.zone === 'tabs' ? 'drop-target' : ''}`}
                role="tablist"
                onDragOver={(e) => onGroupDragOver(e, g.id, 'tabs')}
                onDragLeave={onGroupDragLeave}
                onDrop={(e) => onGroupDrop(e, g.id, 'tabs', g.tabs.length)}
              >
                {leftSlot /* 휴대폰 ☰ (탐색기 열기) — 넓은 화면에서는 숨김 */}
                {/* 휴대폰은 칸을 하나만 보여 주므로, 컴퓨터에서 나눠 둔 다른 칸으로 가는 버튼 */}
                {order.length > 1 && (
                  <button
                    type="button"
                    className="tab-bar-button only-sm"
                    aria-label={`다른 칸 보기 (지금 ${order.indexOf(g.id) + 1}/${order.length})`}
                    onClick={() => dispatch({ type: 'focusGroup', groupId: order[(order.indexOf(g.id) + 1) % order.length] })}
                  >
                    ⇆ {order.indexOf(g.id) + 1}/{order.length}
                  </button>
                )}
                {g.tabs.map((t, ti) => {
                  const info = tabInfo(t);
                  const isDirty = dirty[dirtyKey(g.id, t.key)];
                  const active = g.active === t.key;
                  return (
                    <div
                      key={t.key}
                      role="tab"
                      aria-selected={active}
                      tabIndex={active ? 0 : -1}
                      className={`tab ${active ? 'active' : ''} ${info.missing ? 'missing' : ''}`}
                      title={info.title ?? info.label}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData(DRAG_TAB, JSON.stringify({ groupId: g.id, key: t.key }));
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      onDragOver={(e) => onGroupDragOver(e, g.id, 'tabs')}
                      onDrop={(e) => onGroupDrop(e, g.id, 'tabs', ti)}
                      onClick={() => dispatch({ type: 'activate', groupId: g.id, key: t.key })}
                      onAuxClick={(e) => e.button === 1 && requestClose(g.id, t.key)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') dispatch({ type: 'activate', groupId: g.id, key: t.key });
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setMenu({ anchor: { x: e.clientX, y: e.clientY }, groupId: g.id, key: t.key });
                      }}
                    >
                      {/* Alt 를 누르고 있으면 지금 칸의 탭 번호 (Alt+번호로 바로 가기, 9 = 마지막) */}
                      {altHeld && focusedGroup && (ti < 8 || ti === g.tabs.length - 1) && (
                        <span className="tab-number" aria-hidden="true">
                          {ti < 8 ? ti + 1 : 9}
                        </span>
                      )}
                      <span className="tab-icon" aria-hidden="true">{info.icon}</span>
                      <span className="tab-label">{info.label}</span>
                      <button
                        type="button"
                        className={`tab-close ${isDirty ? 'dirty' : ''}`}
                        aria-label={isDirty ? `${info.label} 닫기 (저장 안 됨)` : `${info.label} 닫기`}
                        onClick={(e) => {
                          e.stopPropagation();
                          requestClose(g.id, t.key);
                        }}
                      >
                        <span className="dot" />
                        <span className="x">
                          <Glyph name="close" size={16} />
                        </span>
                      </button>
                    </div>
                  );
                })}
                <div className="tab-bar-fill" />
                {g.active && canSplit && (
                  <>
                    <button type="button" className="tab-bar-button hide-sm" title={`오른쪽으로 나누기 (${SPLIT_RIGHT})`} aria-label="오른쪽으로 나누기" onClick={() => dispatch({ type: 'split', groupId: g.id, side: 'right' })}>
                      <Glyph name="splitRight" size={18} />
                    </button>
                    <button type="button" className="tab-bar-button hide-sm" title={`아래로 나누기 (${SPLIT_DOWN})`} aria-label="아래로 나누기" onClick={() => dispatch({ type: 'split', groupId: g.id, side: 'down' })}>
                      <Glyph name="splitDown" size={18} />
                    </button>
                  </>
                )}
              </div>

              <div
                className="group-body"
                onDragOver={(e) => onGroupDragOver(e, g.id, 'body')}
                onDragLeave={onGroupDragLeave}
                onDrop={(e) => onGroupDrop(e, g.id, 'body')}
              >
                {g.tabs.map((t) => {
                  const visible = g.active === t.key;
                  return (
                    <div key={t.key} className="tab-panel" role="tabpanel" hidden={!visible}>
                      {renderTab(t, {
                        groupId: g.id,
                        visible,
                        focused: visible && focusedGroup,
                        onDirtyChange: (value) => setTabDirty(g.id, t.key, value),
                      })}
                    </div>
                  );
                })}
                {!g.tabs.length && (
                  <div className="editor-empty">
                    {onlyEmpty ? emptyHint : <p className="muted">이 칸은 비어 있어요.</p>}
                  </div>
                )}
                {dropHint?.groupId === g.id && dropHint.zone !== 'tabs' && (
                  <div className={`drop-zone ${dropHint.zone}`}>{SIDES[dropHint.zone] ?? '여기에 열기'}</div>
                )}
              </div>
            </section>
          </div>
        );
      })}

      {splitters.map((sp) => (
        <div
          key={sp.key}
          className={`group-splitter ${sp.dir}`}
          role="separator"
          aria-orientation={sp.dir === 'row' ? 'vertical' : 'horizontal'}
          aria-label={sp.dir === 'row' ? '칸 너비 조절' : '칸 높이 조절'}
          style={
            sp.dir === 'row'
              ? { left: pct(sp.at), top: pct(sp.node.y), height: pct(sp.node.h) }
              : { top: pct(sp.at), left: pct(sp.node.x), width: pct(sp.node.w) }
          }
          onPointerDown={(e) => startResize(e, sp)}
        />
      ))}

      {menu && (
        <ContextMenu anchor={menu.anchor} onClose={() => setMenu(null)} label="탭 메뉴">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(null);
              requestClose(menu.groupId, menu.key);
            }}
          >
            <Glyph name="close" size={18} /> 닫기
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const g = layout.groups.find((x) => x.id === menu.groupId);
              const others = g?.tabs.filter((t) => t.key !== menu.key) ?? [];
              setMenu(null);
              if (others.some((t) => dirty[dirtyKey(menu.groupId, t.key)])) return onNotice?.('저장하지 않은 탭이 있어요. 하나씩 닫아 주세요.');
              dispatch({ type: 'closeOthers', groupId: menu.groupId, key: menu.key });
            }}
          >
            <Glyph name="tabClose" size={18} /> 다른 탭 모두 닫기
          </button>
          {canSplit &&
            [
              ['right', 'splitRight', '오른쪽에 나란히 열기'],
              ['down', 'splitDown', '아래에 열기'],
            ].map(([side, icon, label]) => (
              <button
                key={side}
                type="button"
                role="menuitem"
                className="hide-sm"
                onClick={() => {
                  const g = layout.groups.find((x) => x.id === menu.groupId);
                  const tab = g?.tabs.find((t) => t.key === menu.key);
                  setMenu(null);
                  if (tab) dispatch({ type: 'openToSide', tab, fromGroupId: menu.groupId, side });
                }}
              >
                <Glyph name={icon} size={18} /> {label}
              </button>
            ))}
        </ContextMenu>
      )}

      {confirm && (
        <Dialog title="저장하지 않은 내용" onClose={() => setConfirm(null)}>
          <p>고친 내용을 저장하지 않았어요. 그냥 닫을까요?</p>
          <div className="dialog-buttons">
            <button type="button" onClick={() => setConfirm(null)}>계속 편집</button>
            <button
              type="button"
              className="danger-fill"
              onClick={() => {
                close(confirm.groupId, confirm.key);
                setConfirm(null);
              }}
            >
              저장 안 하고 닫기
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
