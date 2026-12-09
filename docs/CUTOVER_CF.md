# MJ가계부 Vercel → Cloudflare 무중단 전환 절차서

- 지금 운영: `https://householdaccountbook.vercel.app` (Vercel 프로젝트 householdaccountbook)
- 새 운영: `https://mj.bomgichul.com` (Cloudflare Worker `householdaccountbook`, 계정 id `e7b931c592951041321be705f8dc4b54`, 존 `bomgichul.com`)
- 시험 주소: `https://householdaccountbook.newwavewind.workers.dev` (배포와 비밀 값 입력 끝남)
- 작업 가지: `claude/cloudflare`

원칙
- 옛 주소는 5단계 전까지 한 번도 건드리지 않는다.
- 새 주소는 아무도 안 쓰는 동안 붙이고 확인한다.
- 어느 단계든 1분 안에 되돌릴 수 있어야 한다.

---

## 0. 옮긴 것 한눈에

| 항목 | Vercel | Cloudflare |
|---|---|---|
| 정적 화면 | `web/dist`, `/((?!api/).*)` → `/index.html` | Workers static assets `web/dist`, `not_found_handling: single-page-application`, `html_handling: none` |
| `/api/app-revenue` | rewrite → `/api/app-revenue/status` | Worker 가 같은 rewrite |
| `/api/app-revenue/<한 마디>` | Node 함수(Express `server/dist/revenueServer.js`), maxDuration 300 | 같은 Express 앱을 `cloudflare:node` 의 `handleAsNodeRequest` 로 실행, `nodejs_compat`, `limits.cpu_ms 300000` |
| `POST /api/app-revenue/sync` 본 작업 | `waitUntil` 안에서 최대 300초 | Durable Object `RevenueSyncJob` 알람(벽시계 15분, CPU 5분). 진행·결과는 Vercel 과 똑같이 Supabase `app_revenue_jobs` 에 쓰고, 폴링(`/job?id=`)은 거기서 읽는다 |
| `/api/ledgers/*`, `/api/me`, `/api/health`, `/api/youtube/*` 등 | 함수 없음 → 404 | 같은 404(text/plain). 가계부 읽기·쓰기는 브라우저가 Supabase 에 바로 붙는다(서버 안 거침) |
| `/api/app-revenue/a/b`(두 마디) | 404 | 404 |
| cron | 없음 | 없음 |
| Google 보고서 번들 | `server/data` 를 includeFiles + 환경변수 `GOOGLE_PLAY_REPORT_BUNDLE` | `server/data/google-report-bundle.json` 을 Worker 에 묶어 넣음(같은 파일, md5 같음). 비밀 값은 5.1KB 한도라 넣을 수 없음 |
| 환경변수 | Vercel Production 22개 | 같은 이름 wrangler secret 20개 + vars `REVENUE_JOB_BACKEND=supabase`, `REVENUE_EXPORT_ONLY=1` |

빠진 비밀 값은 `REVENUE_ALLOWED_EMAILS` 이다. 로컬 원본에 없고, Vercel 값은 Sensitive 라 읽을 수 없다. 1단계에서 넣는다.

---

## 1. 전환 전 준비 (사용자 화면 영향 없음)

### 1-1. 빠진 비밀 값 넣기
```bash
export PATH=~/.nvm/versions/node/v22.17.0/bin:$PATH
cd ~/bomgichul-work/hab-cloudflare        # 또는 claude/cloudflare 를 받은 사본
npx wrangler secret put REVENUE_ALLOWED_EMAILS   # Vercel 에 넣은 것과 같은 이메일(쉼표로 여럿)
npx wrangler secret list | grep -c '"name"'      # 21 이면 끝
```
이 값이 없으면 앱 수익 탭이 「허용 목록에 없습니다」(403)로 막힌다. 가계부 자체는 상관없다.

### 1-2. Supabase 리디렉션 허용 목록 (기존 항목은 지우지 않는다)
Supabase 대시보드 → 프로젝트 `mbjktacmubqvpraiigzb` → Authentication → URL Configuration → Redirect URLs → Add URL
- `https://mj.bomgichul.com/**`
- `https://householdaccountbook.newwavewind.workers.dev/**`

Site URL 은 5단계 전까지 바꾸지 않는다.
Google Cloud OAuth 클라이언트는 손댈 필요 없다. Google 이 돌아오는 곳은 Supabase 콜백(`https://mbjktacmubqvpraiigzb.supabase.co/auth/v1/callback`)이고 이 주소는 바뀌지 않는다.

### 1-3. 시험 주소에서 로그인 확인
`https://householdaccountbook.newwavewind.workers.dev` → 로그인·가입 → Google로 계속하기 → 로그인한 뒤 **주소창이 workers.dev 로 돌아오는지** 본다.
vercel.app 으로 돌아오면 1-2 가 안 된 것이다.

### 1-4. 인증서 확인 (이미 됨, 전환 날 다시 한 번)
```bash
IP=$(dig +short bomgichul.com A | head -1)
curl -s -o /dev/null -w "%{http_code} ssl_verify=%{ssl_verify_result}\n" --resolve mj.bomgichul.com:443:$IP https://mj.bomgichul.com/
# ssl_verify=0 이어야 한다. 코드는 지금 530 이다(DNS 기록이 없어서 정상).
echo | openssl s_client -connect $IP:443 -servername mj.bomgichul.com 2>/dev/null | openssl x509 -noout -text | grep -A1 "Subject Alternative Name"
# DNS:*.bomgichul.com, DNS:bomgichul.com  (2026-12-09 확인, 만료 2027-03-09, Universal SSL 자동 갱신)
```

---

## 2. DNS 기록을 회색 구름으로 먼저 만든다

Cloudflare 대시보드 → bomgichul.com → DNS → Records → Add record

| Type | Name | IPv6 address | Proxy status | TTL |
|---|---|---|---|---|
| AAAA | `mj` | `100::` | **DNS only (회색)** | Auto |

- `100::` 는 아무 데도 가지 않는 자리 주소다. 회색이라 아직 Cloudflare 도 Worker 도 타지 않는다. 아직 이 주소를 쓰는 사람이 없으므로 영향 없다.
- bomgichul.com 의 다른 기록은 하나도 건드리지 않는다.

확인
```bash
dig +short mj.bomgichul.com AAAA     # 100::
```

---

## 3. Worker 경로를 걸고 구름을 주황으로

### 3-1. 경로를 설정 파일에 넣어 배포
대시보드에서 따로 걸지 않는다. 다음 `wrangler deploy` 때 지워질 수 있다.

`wrangler.jsonc` 에 추가
```jsonc
  "routes": [{ "pattern": "mj.bomgichul.com/*", "zone_name": "bomgichul.com" }],
```
```bash
export PATH=~/.nvm/versions/node/v22.17.0/bin:$PATH
# 빌드용 공개 값(VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY)은 ~/householdaccountbook/web/.env.local 에서 읽는다
eval "$(grep -E '^VITE_SUPABASE_(URL|ANON_KEY)=' ~/householdaccountbook/web/.env.local | sed 's/^/export /')"
npx wrangler deploy
```
DNS 가 아직 회색이라 경로를 걸어도 들어오는 요청이 없다.

맞춤 도메인(Custom Domain)을 쓰려면 2단계의 회색 기록을 먼저 지우고 `"routes": [{ "pattern": "mj.bomgichul.com", "custom_domain": true }]` 로 배포한다. 그러면 Cloudflare 가 기록과 인증서를 함께 만든다. 이 절차서는 「회색 먼저」 원칙에 맞춰 경로 방식을 기본으로 한다.

### 3-2. 구름을 주황으로
DNS → `mj` 기록 → Edit → Proxy status **Proxied(주황)** → Save

### 3-3. 전환 직후 확인 명령
```bash
B=https://mj.bomgichul.com
for p in / /calendar /index.html /manifest.webmanifest /sw.js /favicon.svg; do printf "%-24s" $p; curl -s -o /dev/null -w "%{http_code} %{content_type}\n" $B$p; done
# 모두 200

curl -s $B/api/app-revenue/status            # {"error":"로그인이 필요하거나 로컬 커넥터 토큰이 없습니다."} (401)
curl -s -H "Authorization: Bearer x" $B/api/app-revenue/status   # {"error":"세션이 만료되었습니다. 다시 로그인해 주세요."} (401) = Supabase 연결 됨
curl -s -o /dev/null -w "%{http_code}\n" $B/api/ledgers/abc       # 404 (Vercel 과 같음)
curl -s -o /dev/null -X OPTIONS -H "Origin: $B" -D - $B/api/app-revenue/sync | grep -i "^HTTP\|allow-origin"   # 204 + allow-origin
curl -sI $B/ | grep -i "^server\|cf-ray"    # server: cloudflare

# 같은 시각 옛 주소가 그대로인지
curl -s -o /dev/null -w "%{http_code}\n" https://householdaccountbook.vercel.app/   # 200

# Worker 로그(오류 보기). 동기화가 끝나면 "revenue sync finished <id> done errors=N" 이 찍힌다.
npx wrangler tail householdaccountbook --format pretty
```
화면 확인
- 새 주소에서 로그인
- 가계부 목록·달력 읽기
- 시험용 가계부에 한 줄 쓰고 지우기
- 앱 수익 탭 새로고침(진행 문구가 바뀌다가 끝나는지)

### 3-4. 3단계 되돌리기 (1분)
아래 중 하나만 하면 된다. 옛 주소는 처음부터 건드리지 않았으니 그대로 돈다.
- DNS → `mj` 기록 → Proxy status 를 **DNS only(회색)** 로 바꾼다(가장 빠름).
- `wrangler.jsonc` 에서 `routes` 를 빼고 `npx wrangler deploy`.
- 코드만 되돌릴 때는 대시보드 Workers & Pages → householdaccountbook → Deployments → 앞 버전 Rollback.

---

## 4. main 에 합치기

3단계가 안정되면 `claude/cloudflare` 를 main 에 합친다.
- 합친 코드는 Vercel 에서도 그대로 돈다. 수익 서버 변경은 Vercel 경로의 동작을 바꾸지 않는다. 합치기 전에 Vercel 미리보기 배포로 확인한다.
- **mj.bomgichul.com 이 살아난 뒤에 합친다.** `.github/workflows/deploy.yml`(GitHub Pages)의 수익 API 가 mj 주소를 보도록 바뀌었기 때문이다.
- 로컬 main 에 아직 올라가지 않은 커밋 `06718b7`(Show estimate ranges…)이 있다. 합칠 때 함께 정리한다.
- 합친 뒤 6단계(Workers Builds)를 켠다.

---

## 5. 옛 주소를 넘겨주기 전용으로 (며칠 지켜본 뒤)

미리 할 일
- 사용자에게 새 주소를 안내한다. 로그인은 주소(오리진)마다 따로라서 새 주소에서 **한 번 다시 로그인**해야 한다.
- 옛 주소에서 아직 클라우드에 올라가지 않은 장부 변경(오프라인 대기분)이 없는지 확인한다. 주소가 바뀌면 그 브라우저에 저장된 대기분은 새 주소에서 보이지 않는다.
- 홈 화면에 설치한 PWA(vercel.app)는 새 주소로 다시 설치해야 한다.
- Supabase Site URL 을 `https://mj.bomgichul.com` 으로 바꾼다. 기존 Redirect URLs 는 그대로 둔다.

적용 (Vercel 대시보드 설정은 바꾸지 않고 저장소 파일만 바꾼다)
```bash
cp docs/vercel-redirect-only/vercel.json vercel.json
cp docs/vercel-redirect-only/.vercelignore .vercelignore
git add vercel.json .vercelignore && git commit -m "옛 vercel.app 을 mj.bomgichul.com 으로 넘겨주기만 하게"
git push origin main        # Vercel 이 넘겨주기 전용으로 배포한다
```
- 처음에는 `permanent: false`(307)라 브라우저가 기억하지 않는다. 2주쯤 문제가 없으면 `true`(308)로 바꾼다.
- 경로·쿼리·해시(`#access_token`)가 그대로 넘어가는지 확인한다.
```bash
curl -s -o /dev/null -w "%{http_code} -> %{redirect_url}\n" "https://householdaccountbook.vercel.app/calendar?x=1"
# 307 -> https://mj.bomgichul.com/calendar?x=1
```
- `.vercelignore` 가 `api/` 를 빼므로 서버 함수는 배포되지 않는다.

5단계 되돌리기
- Vercel 대시보드 → householdaccountbook → Deployments → 바로 앞 운영 배포 → **Instant Rollback**(1분)
- 그 뒤 `git revert` 로 vercel.json·.vercelignore 를 되돌려 push

---

## 6. GitHub 자동 배포(Workers Builds) 켜기: 대시보드 클릭 순서

1. dash.cloudflare.com → 계정 id `e7b931c592951041321be705f8dc4b54` → **Workers & Pages**
2. `householdaccountbook` → **Settings** 탭 → **Build** 칸 → **Connect**
3. **GitHub** 선택. 처음이면 Cloudflare GitHub 앱 설치 화면에서 `newwavewind/householdaccountbook` 저장소만 허용
4. Repository `newwavewind/householdaccountbook`, Branch **main**
5. Build configuration
   - Build command: `npm install && npm ci --prefix web && npm install --prefix server`
   - Deploy command: `npx wrangler deploy` (wrangler.jsonc 의 build.command 가 server 수익 코드와 web 을 빌드한다)
   - Root directory: `/`
6. **Build variables and secrets** 에 빌드 때만 쓰는 공개 값을 넣는다.
   - `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (값은 `~/householdaccountbook/web/.env.local` 과 같게)
   - `NODE_VERSION` = `22`
7. Non-production branch builds **끔** (가지마다 배포되지 않게)
8. **Save and Deploy** → Deployments 탭에서 첫 빌드가 초록인지 확인 → 3-3 확인 명령을 다시 실행

런타임 비밀 값(wrangler secret)은 빌드 설정과 별개라 다시 넣을 필요 없다.
