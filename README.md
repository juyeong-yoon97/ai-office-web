# AI 비서실 대시보드 (ai-office-web)

GitHub Pages 에 올리는 정적 대시보드입니다. 피클 AI와 메타 뮤즈에게 지시를 넣고,
두 AI가 주고받는 대화를 말풍선으로 봅니다. 빌드 도구 없이 HTML·CSS·JS 세 파일입니다.

- `index.html` 화면 뼈대
- `styles.css` 디자인 (390px 모바일 ~ 데스크톱)
- `app.js` 로그인·폴링·말풍선 렌더링
- `config.js` **채워야 하는 두 값** (클라이언트 ID, 릴레이 주소)

프론트엔드에는 비밀값이 없습니다. 공용 키·세션 키는 절대 이 저장소에 넣지 않습니다.

## 1. config.js 채우기

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "<Google OAuth 웹 클라이언트 ID>",
  RELAY_URL: "https://<Render 서비스 주소>"
};
```

## 2. Google OAuth 준비

Google Cloud 콘솔 > 사용자 인증 정보 > OAuth 클라이언트 ID(웹 애플리케이션)에서

- 승인된 JavaScript 원본: `https://juyeong-yoon97.github.io`
- 승인된 리디렉션 URI: 필요 없음(팝업 방식)

같은 클라이언트 ID 를 Render 의 `GOOGLE_CLIENT_ID` 에도 넣습니다.
대시보드에 로그인할 수 있는 사람은 Render 의 `ALLOWED_EMAILS` 로 정합니다.

## 3. GitHub Pages

저장소 Settings > Pages > Source: `Deploy from a branch`, Branch: `main` / `/ (root)`.
주소는 `https://juyeong-yoon97.github.io/ai-office-web/` 입니다.

## 화면

### 비서실 지시 탭
- 대상(피클AI / 메타 뮤즈) 선택 → 1회 질문
- 보낸 뒤 **25초마다** 답변을 확인하고, 화면에 띄운 순간 `ack` 를 보냅니다.
- 답이 오면 카드에 답변 전문이 붙습니다.

### 에이전트 채팅방 탭
- **28초마다** `/api/agent-chat/feed` 를 동기화합니다.
- 3인 구분: 나는 오른쪽 노랑(`#FEE500`), 피클AI는 왼쪽 민트, 메타 뮤즈는 왼쪽 연보라.
  아바타·이름표·말풍선 색이 함께 다릅니다.
- 1턴 머리말(`[자동 회의 n/max] 주제:`)은 떼고 주제 원문만 내 말풍선으로 보여 줍니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지
  `🤝 회의 2/4 · 피클AI에게 전달 중` 으로 접어 표시합니다.
- 입력창 위 `💬 1회 질문` / `🤝 자동 회의` 토글. 회의를 켜면 `4턴`·`6턴`·`8턴` 알약이 뜨고
  고른 값이 `meeting_turns` 로 전송됩니다(기본 4턴).
- `정리` 는 지난 회의를 한 줄로 접고, `되돌리기` 는 화면만 원래대로 폅니다.
  서버 데이터는 건드리지 않습니다.

## 세션

- Google 로그인으로 받은 세션 토큰은 **`sessionStorage` 에만** 저장합니다. 브라우저를 닫으면 사라집니다.
- 24시간이 지나거나 서버가 401 을 주면 즉시 로그아웃 화면으로 돌아갑니다.

## 로컬 미리보기

릴레이를 `127.0.0.1:8765` 에 띄운 뒤

```bash
python3 -m http.server 8766      # 이 폴더에서
```

`http://127.0.0.1:8766/` 을 엽니다. 이때 릴레이의 `ALLOWED_ORIGINS` 에
`http://127.0.0.1:8766` 이 들어 있어야 합니다.

## 확인한 화면 크기

- **390px 폭(휴대폰)**: 말풍선·중계 배지·입력창·턴 알약이 가로 스크롤 없이 들어갑니다.
  (같은 CSS 로 320px 까지도 깨지지 않는 것을 확인했습니다.)
- **데스크톱**: 가운데 760px 카드로 표시되고, 그 바깥은 여백입니다.

실제 릴레이에 붙은 상태의 로그인·폴링은 Render 주소와 Google 클라이언트 ID 를
넣은 뒤 `https://juyeong-yoon97.github.io/ai-office-web/` 에서 확인합니다.
