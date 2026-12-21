# ide.hub

Komandaların Claude ilə həll etdiyi Jira tasklarının ortaq tarixçəsi.

Developer Claude Code-da öz Team seat-i ilə işləyir. Limit də onun öz seat-indən gedir, platforma API açarı istifadə etmir. Plugin developerin yazdıqlarını və Claude-un cavablarını Jira açarına görə bu platformaya yazır. Komandanın digər üzvləri tarixçəni görür, Claude isə növbəti sessiyalarda bu tarixçəni oxuya bilir.

```
Developer ── Claude Code (öz seat-i)
                │ hooks: SessionStart / UserPromptSubmit / Stop  →  POST /api/hooks/*
                │ MCP: get_team_context, get_task_history, search_solutions, save_solution
                ▼
         ide.hub.naic.az  (Node + SQLite)  ← Google ilə giriş, komandalar, kontekst, tasklar
                ▲
         hub.naic.az-dan keçid
```

## Necə işləyir

| An | Nə baş verir |
|---|---|
| Sessiya açılır | Developerin komandasının kontekst sənədləri (md) Claude-a verilir |
| Developer `/connect https://az-naic.atlassian.net/browse/ECIS-2038 [başlıq]` yazır (yalnız Jira task linki; istənilən Jira saytı və layihəsi olar, modelin linkə girişi yoxdursa developerə özü deyir), ya da web-də **+ Yeni sessiya** düyməsinə basır: brauzer `claude://code/new?q=/ide-hub:connect …&folder=<qovluq>` linki ilə Claude Desktop-da (Code tab) layihə qovluğunda yeni sessiya qaralaması açır, əmr hazır yazılmış olur (terminal üçün `claude-cli://open?q=…&cwd=…` də var), developer Enter basır (qovluq yalnız brauzerin localStorage-ində saxlanılır) | Sessiya həmin taska bağlanır. Taskın əvvəlki tarixçəsi varsa, Claude onu oxuyub qısaca danışır |
| Developer `/disconnect` yazır | Yazma dayanır |
| Claude cavab verir | Cavabın mətni və dəyişdirilən faylların siyahısı hub-a yazılır |
| Developer `/task-done` yazır | Claude "Problem / Səbəb / Həll / Fayllar / Commit" xülasəsini hub-a yazır |

Sessiya yalnız `/connect` ilə taska qoşulur. Sərbəst mətndən açar axtarılmır. Qoşulmamış sessiyanın mesajları kompüterdən heç çıxmır, qoşulma vəziyyətini hook lokalda saxlayır. `/connect 2241` kimi yalnız nömrə yazılanda komandanın Jira açarı əlavə olunur. Yalnız öz komandalarınızın Jira layihələrinə qoşulmaq olar.

Görünürlük: task yalnız aid olduğu komandanın üzvlərinə görünür. Komanda yaratmaq və kontekst sənədlərini redaktə etmək yalnız `ADMIN_EMAILS` siyahısındakı şəxslərə açıqdır.

Komandaya qoşulma admin təsdiqi ilə olur. İşçi "Qoşulma sorğusu" göndərir, istəsə qeyd də yazır. Admin komanda səhifəsindəki "Qoşulma sorğuları" bölməsində sorğunu təsdiqləyir və ya rədd edir. Komandalar siyahısında hər komandanın yanında gözləyən sorğuların sayı görünür. Admin üzvü komandadan çıxara da bilər. Adminlər özləri birbaşa qoşulur.

## Giriş və adminlər

- Giriş yalnız Google ilə olur, yalnız `ALLOWED_DOMAINS` (`naic.az`) Workspace hesabları ilə. Şəxsi Gmail, başqa domen və şirkət ünvanı ilə açılmış şəxsi Google hesabı (Google `hd` vermir) rədd olunur, istifadəçiyə səbəb göstərilir.
- Adminlər `.env`-dəki `ADMIN_EMAILS` siyahısıdır (vergüllə). Nümunə: `ad.soyad@naic.az,ikinci.admin@naic.az`. Dəyişiklikdən sonra serveri yenidən başladın.
- Adminlər komanda yaradır, kontekst sənədlərini idarə edir, qoşulma sorğularını təsdiqləyir və üzvləri çıxarır.

## Google girişi (bir dəfə)

1. Google Cloud Console → **APIs & Services → OAuth consent screen**: User type **Internal** (yalnız naic.az hesabları).
2. **Credentials → Create credentials → OAuth client ID → Web application**. Authorized redirect URIs:
   - `http://localhost:3000/auth/google/callback` (lokal)
   - `https://ide.hub.naic.az/auth/google/callback` (production)
3. Client ID və Client secret-i `.env`-də `GOOGLE_CLIENT_ID` və `GOOGLE_CLIENT_SECRET`-ə yazın.

## Lokal işə salmaq

Node 24 lazımdır. Build addımı yoxdur, Node TypeScript faylını birbaşa işlədir. `npm` skriptləri `.env` faylını özləri oxuyur.

```bash
npm install
cp .env.example .env   # BASE_URL=http://localhost:3000, SESSION_SECRET və Google açarlarını doldurun
npm run dev            # http://localhost:3000
```

## Production

1. Yuxarıdakı **Google girişi** addımları (production redirect URI ilə).
2. `.env.example` faylını `.env` kimi köçürüb doldurun (`SESSION_SECRET`: `openssl rand -hex 32`).
3. İşə salın:
   ```bash
   docker compose up -d --build
   ```
   Nginx və ya load balancer TLS-i bağlayıb `127.0.0.1:3000`-ə ötürür. `/healthz` health check üçündür.
4. **Plugin repo:** `plugin/` qovluğunu ayrıca GitLab reposuna qoyun (məs. `platform/ide-hub-plugin`). `PLUGIN_MARKETPLACE` dəyişəninə həmin reponun clone URL-ini yazın. Repo developerlərin clone edə biləcəyi yerdə olmalıdır.
5. hub.naic.az-a `https://ide.hub.naic.az` keçidini əlavə edin.

## Developer üçün quraşdırma

Bu təlimat platformada **Qoşulma** səhifəsində də var, şəxsi token ilə birlikdə.

1. ide.hub-a Google ilə daxil olun və komandanıza qoşulma sorğusu göndərin. Admin təsdiqləyəndən sonra davam edin.
2. **Qoşulma → Token yarat.** Tokeni `~/.zshrc` faylına yazın:
   ```bash
   export IDE_HUB_URL="https://ide.hub.naic.az"
   export IDE_HUB_TOKEN="ideh_..."
   ```
3. Claude Code-da:
   ```
   /plugin marketplace add https://gitlab.naic.az/platform/ide-hub-plugin.git
   /plugin install ide-hub@naic
   ```

Əlavə dəyişənlər:
- `IDE_HUB_TEAM=frontend`: həmin shell-də əsas komandanın əvəzinə başqa komanda işlədilir.
- `IDE_HUB_DISABLED=1`: yazmanı müvəqqəti dayandırır.
- `IDE_HUB_DEBUG=1`: hook xətalarını göstərir.

Hub əlçatan olmasa, hook səssizcə keçir və Claude Code-un işinə mane olmur.

## Struktur

```
src/
  server.ts   Express app, cookie session, təhlükəsizlik başlıqları
  config.ts   mühit dəyişənləri
  auth.ts     Google OAuth, şəxsi tokenlər
  db.ts       SQLite sxemi və sorğular (node:sqlite)
  tasks.ts    task açarının tapılması, Claude üçün kontekst və tarixçə
  api.ts      hook endpoint-ləri  (/api/hooks/session-start | prompt | response)
  mcp.ts      MCP server          (/mcp, Streamable HTTP, stateless)
  web.ts      səhifələr: tasklar, task, komandalar, kontekst, qoşulma
  views.ts    HTML şablonu, escape, təhlükəsiz Markdown
plugin/       Claude Code marketplace + ide-hub plugin-i (hooks, /task-done, .mcp.json)
```

## Sonrakı addımlar (MVP-də yoxdur)

- **claude.ai / Desktop istifadəçiləri:** MCP-də `record_exchange` aləti artıq var. claude.ai-a custom connector kimi qoşmaq üçün isə MCP-yə OAuth girişi lazımdır, çünki claude.ai bearer token qəbul etmir.
- **Jira inteqrasiyası:** `/task-done` xülasəni Jira-ya şərh kimi də yazsın, task başlığı Jira-dan gəlsin.
- **Çox komandanın eyni anda istifadəsi:** SQLite əvəzinə Postgres və tam mətn axtarışı.
- **Kontekst sənədləri:** UI-da yapışdırmaq əvəzinə repodakı `.md` faylları webhook ilə avtomatik sinxronlaşsın.
- **Məxfilik:** hook-lar developerin yazdığı hər şeyi göndərir. Developerlərə bunu bildirin, şifrə və ya açarları prompt-a yazmasınlar. Lazım olsa, serverdə secret maskalama əlavə edin.
