import Dialog from '../components/common/Dialog.jsx';
import { SHORTCUT_GROUPS } from './shortcuts.js';

// 키 하나 묶음 (예: '⌘ + Shift + \' → [⌘] [Shift] [\])
export function Keys({ k }) {
  return (
    <span className="welcome-keys">
      {k.split(' + ').map((part) => (
        <kbd key={part}>{part}</kbd>
      ))}
    </span>
  );
}

// 드라이브 · 편집기 단축키 모음 창 (탐색기 위 ⌨ 버튼 · ? 키). 목록은 shortcuts.js 의 SHORTCUT_GROUPS 한 곳
export default function ShortcutsDialog({ onClose }) {
  return (
    <Dialog title="단축키" onClose={onClose} className="shortcuts-dialog">
      <div className="shortcuts-groups">
        {SHORTCUT_GROUPS.map((group) => (
          <section key={group.title} className="shortcuts-group">
            <h3>{group.title}</h3>
            <dl>
              {group.items.map((item) => (
                <div key={item.label} className="shortcuts-row">
                  <dt>{item.label}</dt>
                  <dd>
                    {item.keys.map((k, i) => (
                      <span key={k} className="shortcuts-alt">
                        {i > 0 && <span className="shortcuts-or">·</span>}
                        <Keys k={k} />
                      </span>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p className="shortcuts-tip">
        Alt(맥은 Option)를 누르고 있으면 탭마다 번호가 보여요.
        <br />
        구글 문서 · 시트 화면 안을 누른 뒤에는 단축키가 구글로 가서 안 먹어요. 탭 줄을 한 번 누르면 다시 돼요.
      </p>
    </Dialog>
  );
}
