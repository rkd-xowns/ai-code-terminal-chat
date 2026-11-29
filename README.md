# AI Code Terminal Chat

터미널용 Claude Code(`claude -p`)를 채팅 화면으로 쓰는 맥 앱입니다. 개발자용입니다.
A small macOS chat window for the Claude Code CLI. For developers.

> Anthropic과 관계없는 개인 프로젝트입니다. Not affiliated with Anthropic.

## 무엇이 좋은가
- 데스크톱 앱보다 대화마다 붙는 기본 토큰이 적음(도구·안내를 줄여서 실행)
- 프로젝트 폴더별 대화 목록, 허락 카드, `/` 명령, 사용 한도 보기
- 가벼운 대화(웹 검색만, 기본 약 2천 토큰)
- 일이 끝나거나 허락이 필요하면 맥 알림, 사용 한도가 초기화되는 시각에도 알림(앱이 켜져 있을 때)
- 설정 창(⌘,): 테마, 작업 폴더, 로그인 계정, MCP 연결 상태
- 모든 것이 내 맥 안(127.0.0.1)에서만 돎. 대화 기록도 내 맥에만 저장

## 필요한 것
- macOS 13 이상
- [Node.js](https://nodejs.org) (`brew install node` 또는 nvm)
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code) 설치 후 터미널에서 `claude`로 한 번 로그인 (내 Claude 요금제/계정을 그대로 씀)

## 설치
1. [최신 릴리스](https://github.com/rkd-xowns/ai-code-terminal-chat/releases/latest)에서 `AI-Code-Terminal-Chat.zip`을 받아 풀고, 앱을 `응용 프로그램` 폴더로 옮깁니다.
2. Apple 공증을 받지 않은 앱이라 처음엔 바로 안 열립니다. 앱을 **오른쪽 클릭 → 열기**를 누르거나, 터미널에서:
   ```bash
   xattr -dr com.apple.quarantine "/Applications/AI Code Terminal Chat.app"
   ```
3. 메뉴 **AI Code Terminal Chat → 설정…**(⌘,)의 '바꾸기…'나 **작업 폴더 바꾸기…**에서 프로젝트들이 들어 있는 폴더를 고릅니다. 처음엔 `~/dev`가 있으면 그것, 없으면 홈 폴더입니다.

4. (선택) 같이 들어 있는 `CLAUDE.example.md`를 `~/.claude/CLAUDE.md`로 복사해 고쳐 쓰면 말투·작업 규칙이 모든 대화에 적용됩니다. 개인정보와 비밀 값은 적지 마세요.

## 골라 쓰는 기능 (준비가 좀 필요함, 안 써도 앱은 그대로 돎)
따로 깔거나 적어 넣어야 켜지는 기능입니다. 귀찮으면 건너뛰세요. 준비하지 않으면 그냥 꺼져 있고, 다른 기능에는 영향이 없습니다.

- **폰 알림(아이메시지):** 맥 알림이 뜰 때 폰으로도 메시지를 보냅니다.
  - 준비: 맥 '메시지' 앱에 애플 계정으로 로그인되어 있어야 함. **설정…**(⌘,) → '폰 알림'에 받을 번호(`+8210…`)나 애플 계정 메일을 적고 켭니다.
  - 처음 보낼 때 맥이 '메시지 앱 제어'를 허락할지 묻습니다. 앱이 켜져 있고 맥이 깨어 있을 때만 보냅니다.
- **로컬 모델로 '정리하고 끝내기' + `/` 명령 한국어 설명:** 내 맥의 AI 모델이 대신 해서 Claude 토큰을 아낍니다.
  - 준비: [Ollama](https://ollama.com)를 깔고 `ollama pull gemma4:26b` (약 16GB, 메모리 32GB 이상 맥 권장).
  - Ollama가 없거나 꺼져 있으면 정리는 예전처럼 Claude가 하고, `/` 명령 설명은 영어로 보입니다.
  - 로컬 모델은 Claude보다 정리가 짧고 가끔 빠뜨립니다. 정리 결과가 마음에 안 들면 Ollama를 끄고 쓰세요.

## 주의
- 허락 방식 기본값은 **물어보고 함**입니다. '알아서 함'으로 바꾸면 코드 수정·명령을 묻지 않고 실행합니다(위험한 일은 Claude Code 안전 검사가 막음).
- 화면은 한국어입니다.
- 설정을 바꾸는 기능(플러그인 켜고 끄기, '정리하고 끝내기')은 바꾸기 전 파일을 `~/Library/Application Support/claude-chat/backups`에 남깁니다.

## 라이선스
무료로 쓸 수 있지만 고치기·다시 배포·코드 가져다 쓰기는 안 됩니다. 자세한 건 [LICENSE](LICENSE). All rights reserved.
