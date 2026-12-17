# 문맥 번역

웹페이지 오른쪽의 **번역**을 누르면 제목·메뉴·본문이 Chrome에서 선호하는 언어로 바뀝니다. 다 읽고 **원문**을 누르면 원래 텍스트로 돌아갑니다. 누구나 내려받아 자신의 컴퓨터에 설치하고 본인의 ChatGPT, Claude 또는 Google 계정으로 사용할 수 있습니다.

## 빠른 설치

**준비물**은 macOS 또는 Linux용 데스크톱 Google Chrome, Node.js 20 이상, 사용할 계정으로 로그인한 CLI 하나입니다. Codex CLI, Claude Code, Antigravity CLI(Gemini) 중에서 선택하세요. [Node.js 다운로드](https://nodejs.org/en/download) · [Codex CLI 설치](https://developers.openai.com/codex/cli/) · [Claude Code 설치](https://code.claude.com/docs/en/setup) · [Gemini용 Antigravity CLI 설치](https://antigravity.google/docs/getting-started/?tab=cli)

1. GitHub에서 **Code → Download ZIP**을 누르고 보관할 위치에 압축을 풉니다.
2. 압축을 푼 폴더(`README.md`가 있는 곳)에서 터미널을 엽니다. Codex 사용자는 `codex login`에서 **Sign in with ChatGPT**를, Claude 사용자는 `claude auth login`에서 구독 계정을 선택합니다. Gemini 사용자는 `agy login`에서 **Continue with Google**과 개인 Google 플랜을 선택합니다. 이미 로그인했다면 바로 아래 명령을 실행합니다.

   ```sh
   node scripts/install.mjs
   ```

3. Chrome 주소창에 `chrome://extensions`를 입력하고 **개발자 모드 → 압축해제된 확장 프로그램을 로드합니다(Load unpacked)**를 누릅니다. 2단계 명령이 마지막에 출력한 **extension** 폴더를 선택합니다.
4. 번역할 웹페이지를 새로고침하고 오른쪽의 **번역**을 누릅니다. 기본값은 **Codex CLI · GPT-6 Luna · Medium**입니다. 다른 CLI를 설치했다면 처음 한 번 **⌄ → 번역 설정**에서 **Claude Code** 또는 **Gemini**를 선택하세요. 여기에서 번역 언어도 변경할 수 있습니다.

기존 버전을 업데이트했다면 `chrome://extensions`에서 **문맥 번역**을 새로고침하고 열어 둔 웹페이지도 새로고침합니다. 페이지 버튼을 자동으로 표시하려면 해당 사이트에 대한 확장 프로그램의 액세스를 허용해야 합니다. 사이트 액세스를 클릭할 때만 허용한 경우 도구 모음 아이콘으로 번역을 시작할 수 있습니다.

설치한 뒤에는 평소처럼 Chrome만 열면 됩니다. 프로젝트 폴더를 옮기거나 Node 또는 CLI의 실행 경로가 바뀌면 2단계를 다시 실행하세요. 프로젝트를 옮겼다면 Chrome에서도 새 extension 폴더를 다시 로드하세요.

### Gemini를 추가로 사용할 때

터미널에서 Antigravity CLI를 설치하고 개인 Google 계정으로 로그인합니다. [Google 공식 설치 안내](https://antigravity.google/docs/getting-started/?tab=cli) · [로그인 안내](https://antigravity.google/docs/install/?tab=cli)

```sh
curl -fsSL https://antigravity.google/cli/install.sh | bash
agy login
agy login --status
```

로그인 후 번역 설정에서 **Gemini**를 선택합니다. 모델은 **Gemini 4 Hydrogen · Medium**이며 번역에는 CLI에서 선택한 플랜이 적용됩니다. 개인 플랜 사용 시 번역 프로세스의 AI 크레딧 초과 사용 설정은 꺼집니다. [모델 안내](https://antigravity.google/docs/models/) · [CLI 설정](https://antigravity.google/docs/cli/reference/)

## 번역 동작

- 링크나 강조가 들어간 일반 본문은 해당 구간을 표시해 문단 단위로 번역합니다. 어순이 바뀌어도 기존 링크와 클릭 동작을 유지합니다. 표시가 누락되거나 순서가 어긋나면 그 문단의 텍스트 조각만 다시 번역한 뒤 함께 표시합니다. 복잡한 위젯이나 긴 문단은 기존 텍스트 조각 방식을 사용합니다.
- 일부 구간을 다시 요청하는 동안에도 검증이 끝난 번역은 먼저 표시됩니다. 같은 사이트에서 같은 번역 언어와 CLI를 사용할 때, 일치하는 짧은 탐색 메뉴는 이전 번역을 재사용합니다.
- 번역을 누르면 현재 화면과 그 아래 한 화면 범위에서 읽을 텍스트를 찾습니다. 스크롤하거나 내용을 펼치면 가까워진 구간을 이어서 번역합니다. 아주 긴 텍스트 노드도 구간을 나눠 해당 위치의 조각만 요청합니다. 한 묶음은 보통 24개 구간, 2,800자 이내로 구성하며, 링크가 든 일반 문단은 하나의 번역 단위로 유지합니다. 짧은 페이지는 한 묶음으로 처리합니다. 긴 페이지에서는 여러 묶음을 동시에 번역하고 도착한 결과부터 화면에 반영합니다.
- 같은 Chrome 프로필에서 탭을 여러 개 열어도 동시에 실행하는 CLI 번역은 최대 4개입니다. 나머지는 자리가 나는 순서대로 시작하며, 캐시에서 찾은 메뉴는 바로 표시합니다. 진행률 버튼을 누르면 해당 탭의 작업과 스크롤 번역을 중지하고 **이어서**를 누르면 재개합니다.
- 같은 목록에서 역할과 문구가 같은 짧은 버튼은 한 번 번역해 재사용합니다. 가려진 패널의 글, 광고 슬롯, URL만 있는 줄은 건너뜁니다. 한국어로 번역할 때 글자가 모두 한글인 구간도 건너뜁니다.
- 번역이 끝나고 댓글을 펼치거나 추가 기사를 불러온 뒤 **⌄ → 새로 보이는 텍스트 번역**을 눌러 현재 위치를 다시 확인할 수도 있습니다. **원문**을 누르면 스크롤 번역이 끝나고 이미 바뀐 텍스트도 복원됩니다. 같은 언어와 CLI로 이미 번역한 텍스트는 건너뜁니다. 언어나 CLI를 바꾸면 원문을 기준으로 다시 번역합니다.
- 일반 HTTP(S) 웹페이지의 최상위 문서를 지원합니다. Chrome 내부 페이지, PDF 뷰어, 이미지 속 글자, iframe, Shadow DOM은 대상에서 제외합니다. 코드 블록, 입력 폼, 편집 중인 영역, 숨긴 요소, `translate="no"` 영역도 제외합니다.

## 구독과 데이터

확장 프로그램은 번역을 시작했을 때 선택한 공식 CLI를 로컬에서 실행합니다. CLI가 선택한 AI 서비스에 페이지의 제목과 번역 대상 텍스트를 전송합니다. 언어와 CLI 선택은 로컬 설정에 저장합니다. 본문 번역은 페이지 메모리에 보관합니다. 짧은 메뉴 이름, 메뉴를 구분하는 정보와 번역은 최대 512개까지 Chrome 세션 메모리에 저장하며 브라우저를 종료하면 지워집니다. 서비스 측 데이터 처리는 로그인한 계정의 설정과 정책을 따릅니다.

API 키를 입력하는 단계는 없습니다. 호스트는 선택한 CLI의 로그인 상태를 확인하고 API 키 환경 변수를 CLI에 전달하지 않습니다. 사용량은 선택한 계정에 적용됩니다. Claude 계정에서 추가 사용 크레딧을 켰다면 포함 사용량을 소진한 뒤 별도 비용이 발생할 수 있습니다. [Codex 비대화형 실행](https://developers.openai.com/codex/noninteractive/) · [Claude Code CLI](https://code.claude.com/docs/en/cli-reference) · [Claude 사용 크레딧 안내](https://support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans)

Chrome과 로컬 프로그램은 Native Messaging으로 통신합니다. 설치 스크립트는 이 확장 ID만 허용하는 매니페스트와 실행기를 등록합니다. [Chrome Native Messaging 문서](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)

## 문제 해결

| 증상 | 확인할 내용 |
| --- | --- |
| 로컬 번역 호스트를 찾을 수 없음 | `node scripts/install.mjs`를 다시 실행하고 설치한 브라우저가 Google Chrome인지 확인합니다. |
| 구독 로그인이 필요함 | `codex login status`, `claude auth status` 또는 `agy login --status`로 계정을 확인합니다. 로그인 후 페이지 오른쪽의 **재시도**를 누릅니다. |
| CLI가 필요한 옵션을 지원하지 않음 | 선택한 공식 CLI를 업데이트한 후 설치 명령을 다시 실행합니다. |
| 번역이 중간에 멈춤 | 연결이나 구독 한도를 확인하고 **다시 시도**를 누릅니다. 같은 설정으로 완료된 텍스트는 유지됩니다. |
| 번역할 텍스트가 없음 | 본문이나 접힌 내용을 화면에 표시한 후 다시 번역합니다. |

## 검증

`node --test test/*.test.mjs`는 임시 디렉터리에 호스트를 설치하고 모의 CLI로 세 공급자의 메시지 왕복, API 키 인증 거절, 누락된 번역 검사를 실행합니다. `test/page.html`을 브라우저에서 열면 문단 묶음, 인라인 링크, 긴 본문 분할, 중지, 동적 변경 및 원문 복원을 확인할 수 있습니다. 성공하면 페이지에 **PASS**가 표시됩니다.

삭제하려면 Chrome에서 확장 프로그램을 제거하고, 설치 명령이 출력한 NativeMessagingHosts 경로에서 `local.munmaek.translator.json` 파일과 `local.munmaek.translator` 폴더를 삭제합니다.
