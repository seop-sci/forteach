# AI 팀룸

여러 AI를 한 팀처럼 묶어 쓰는 Windows용 로컬 앱입니다. 첫 버전은 **한 AI가 만들고, 다른 AI가 검토하는** 흐름에 집중합니다.

1. 요청을 적고 "만드는 AI"와 "검토하는 AI"를 고릅니다. (Claude, ChatGPT(Codex), Gemini, 연습용 가짜 AI)
2. 만드는 AI가 결과물을 냅니다.
3. 검토하는 AI가 문제점을 적고 마지막 줄에 `판정: 통과` 또는 `판정: 수정 필요`를 남깁니다.
4. 수정이 필요하면 만드는 AI가 고쳐서 다시 검토를 받습니다. 최대 회차(기본 2회)까지 반복합니다.
5. 같은 방에 추가 요청을 적으면 마지막 결과물을 바탕으로 같은 흐름을 이어 갑니다.

모든 대화는 채팅방처럼 보이고, 방마다 `data/rooms/` 에 저장됩니다.

## 실행 (Windows)

1. [Node.js](https://nodejs.org) LTS 버전을 설치합니다. (18 이상, 추가 패키지 설치는 필요 없습니다)
2. `ai-teamroom` 폴더의 `start.bat` 을 더블클릭합니다.
3. 브라우저에서 `http://127.0.0.1:4317` 이 열립니다. 끄려면 검은 창을 닫거나 Ctrl+C 를 누릅니다.

처음에는 두 칸 모두 **연습용 가짜 AI**로 두고 흐름을 확인해 보세요. 실제 AI는 쓰지 않습니다.

## AI 연결 방식

왼쪽 아래 "에이전트 설정"에서 AI마다 방식을 고릅니다.

| 방식 | 설명 | 필요한 것 |
| --- | --- | --- |
| CLI (기본) | PC에 설치하고 로그인해 둔 명령을 그대로 부릅니다. 구독 요금제를 그대로 쓸 수 있습니다. | `claude`, `codex`, `gemini` 설치와 로그인 |
| API 키 | 각 회사 API를 직접 부릅니다. 쓴 만큼 요금이 나옵니다. | Anthropic, OpenAI, Google AI Studio API 키 |

CLI 설치 (PowerShell 또는 명령 프롬프트):

```
npm install -g @anthropic-ai/claude-code
npm install -g @openai/codex
npm install -g @google/gemini-cli
```

설치 후 각 명령을 한 번 실행해 로그인해 두세요. 설정 화면의 "CLI 설치 확인" 버튼으로 찾을 수 있는지 볼 수 있습니다.

실제로 부르는 명령은 다음과 같습니다. 요청 내용은 명령줄이 아니라 표준 입력으로 넘깁니다.

- Claude: `claude -p --output-format json`
- Codex: `codex exec --skip-git-repo-check --sandbox read-only --output-last-message <임시파일> -`
- Gemini: `gemini --output-format json -m gemini-2.5-flash` (모델 칸을 비우면 무료 요금제에서 되는 flash를 씁니다)

API 키는 이 PC의 `data/config.json` 에만 저장되고 git에는 올라가지 않습니다. 서버는 `127.0.0.1` 에서만 열리므로 다른 PC에서는 접속할 수 없습니다.

## 오류가 났을 때

- 한도 초과, 로그인 만료, 명령을 찾지 못함 같은 오류는 쉬운 한국어로 보여 주고, 원문은 "자세히 보기"에 둡니다.
- 오류나 중지로 멈추면 "다시 시도" 버튼이 나타납니다. 만드는 AI나 검토하는 AI를 바꾼 뒤 누르면 멈춘 단계부터 이어서 합니다.
- Gemini 무료 요금제는 pro 모델 한도가 0일 수 있습니다. 설정의 모델 칸에서 flash 계열을 고르세요.

## 파일 구성

- `server.js` : 로컬 서버, AI 호출, 만들기와 검토 반복
- `public/` : 화면 (index.html, app.js, style.css)
- `start.bat` : Windows 실행 파일
- `data/` : 설정과 작업방 기록 (자동 생성, git 제외)

## 다음에 할 일 (아직 없음)

- 리드 에이전트가 큰 작업을 나눠 여러 AI에게 맡기기
- 답변이 생성되는 동안 글자 단위로 실시간 표시
- CLI가 실제 폴더의 파일을 고치게 하는 모드 (지금은 읽기 전용)
