import Dialog from '../components/common/Dialog.jsx';

// 캘린더 사용법 (화면에 설명을 늘어놓지 않고 "❔ 사용법" 버튼으로만)
export default function CalendarGuide({ onClose }) {
  return (
    <Dialog title="캘린더 사용법" onClose={onClose} wide>
      <div className="tt-guide-body">
        <section>
          <h3>일정</h3>
          <ul>
            <li>
              <strong>날짜 칸</strong>을 누르면 그날 일정을 보고 추가할 수 있어요. 달력 오른쪽 아래 <strong>＋</strong> 버튼은 오늘 날짜로 열려요.
            </li>
            <li>
              색이 채워진 칸이 <strong>내 일정</strong>이에요. 누르거나, 날짜 칸을 열어 <strong>수정·삭제</strong> 버튼을 쓰면 돼요.
            </li>
            <li>종일 일정은 여러 날로, 시간 일정은 하루 안에서 정할 수 있어요.</li>
          </ul>
        </section>
        <section>
          <h3>공개 범위</h3>
          <ul>
            <li>나만 · 직원 선택 · 팀 선택 · 전체 중에서 골라요. 공개한 사람들은 메모도 같이 봐요.</li>
            <li>직원 선택은 이름·팀으로 찾아서 여러 명, 팀 선택은 여러 팀을 고를 수 있어요 (처음엔 내 팀이 체크돼 있어요).</li>
            <li>남이 공유한 일정은 <strong>이름 · 제목</strong>으로 연하게 보이고, 보기만 할 수 있어요.</li>
          </ul>
        </section>
        <section>
          <h3>Google 캘린더</h3>
          <ul>
            <li>
              <strong>Google 캘린더 연결 → 캘린더 주소로 연결</strong>: 구글 캘린더 설정 → 내 캘린더 → <em>캘린더 통합</em> →
              <strong> iCal 형식의 비공개 주소</strong>를 붙여 넣으면 내 구글 일정이 같이 보여요 (보기만).
            </li>
            <li>새 일정·회의실 예약·휴가 창에서 <strong>내 Google 캘린더에도 추가</strong>를 체크하면 구글에도 넣을 수 있어요.</li>
            <li>비공개 주소는 아는 사람 누구나 내 일정을 볼 수 있는 값이에요. 다른 곳에 올리지 마세요.</li>
          </ul>
        </section>
        <section>
          <h3>색 구분</h3>
          <p className="muted">내 일정·공유 일정은 직접 고른 색, Google 은 청록, 회의실·휴가·공지는 아직 시연 데이터예요.</p>
        </section>
      </div>
    </Dialog>
  );
}
