# Політика приватності / Privacy Policy

_Остання редакція: 2026-12-18. Стосується W3IR Browser (репозиторій `ech2corrosionrrd/w3ir-browser`). English version below._

## Українською

### Коротко

W3IR Browser — настільний браузер для Windows. Він працює локально. **Розробник не має серверів, не збирає телеметрію, не отримує звітів про збої, історію, паролі, ключі чи будь-які дані користувача** і не продає й не передає їх нікому. Аккаунтів у W3IR немає.

### Які дані обробляє браузер

Усе зберігається лише на вашому комп'ютері, у теці профілю (`%APPDATA%\W3IR Browser`, додаткові профілі — у `profiles\`):

| Дані | Де і як | Видалення |
|---|---|---|
| Паролі, нотатки, TOTP-секрети, розділ гаманця (seed і адреси) | файл `vault.bin`, шифрування AES-256-GCM, ключ виводиться з майстер-пароля; «перець» захищено DPAPI Windows | видалення файлу сховища |
| Історія, закладки | `places.sqlite`, без шифрування; у вікні інкогніто не записуються | розділ «Очистити дані», автоочищення при виході |
| Cookie, localStorage, кеш сайтів | керує Chromium | «Очистити дані», очищення за період і при виході |
| Нотатки бічної панелі, налаштування, сесія | локальні JSON-файли | видалення файлів профілю |
| Токен GitHub (необов'язково) і ключ синхронізації (необов'язково) | захищені DPAPI; без захищеного сховища не зберігаються | видалення файлу в теці профілю |
| Журнал збоїв | `crash.log` лише на диску, ніколи не надсилається; ключі, токени, seed-подібні послідовності і шляхи домашньої теки редагуються | видалення файлу |

Видалення теки профілю прибирає всі дані браузера. Дані ніде більше не зберігаються й не архівуються.

### Передача даних через мережу

Браузер сам звертається лише до перелічених нижче адрес; решта трафіку — запити сторінок, які ви відкриваєте. У ці запити не входять ваші паролі, ключі чи історія.

| Адреса | Навіщо | Що отримує сторона |
|---|---|---|
| GitHub Releases (`ech2corrosionrrd/w3ir-browser`) | перевірка й завантаження оновлень (підпис перевіряється до запуску) | IP-адресу, версію застосунку (як для будь-якого завантаження з GitHub) |
| `raw.githubusercontent.com`, `malware-filter.gitlab.io` | правила блокувальника реклами і списки шкідливих доменів | IP-адресу |
| RPC-вузли блокчейнів (publicnode, drpc, 1rpc, офіційні; можна змінити або вимкнути) | баланси, перекази, квитанції — лише коли гаманець розблоковано | IP-адресу, публічні адреси гаманця й транзакції, які ви надсилаєте |
| `api.coingecko.com` | ціни токенів, лише якщо ціни увімкнено | IP-адресу |
| `api.pwnedpasswords.com` | перевірка пароля за 5-символьним префіксом SHA-1 (k-анонімність), лише за вашою дією | префікс хешу, не пароль |
| `api.github.com` | сповіщення GitHub, лише якщо ви зберегли токен | токен і IP-адресу, як для будь-якого клієнта GitHub |
| Шлюзи `ipfs.io`, `dweb.link`, `w3s.link`, `arweave.net`, `gateway.irys.xyz`, `arweave.dev` | вміст `ipfs://`, `ipns://`, `ar://`, метадані NFT | адресу, яку ви відкрили, і IP-адресу |

У спокої браузер не робить інших з'єднань (крім автовизначення проксі `wpad`, яке виконує Chromium). Повний перелік із місцем у коді — [ARCHITECTURE.md](ARCHITECTURE.md), розділ «Мережеві запити браузера».

Інші сторони, що можуть отримати дані: GitHub, GitLab, постачальники RPC, CoinGecko, HIBP і шлюзи IPFS/Arweave. Вони діють за власними політиками.

### Необов'язкові можливості

- **ШІ-помічник** працює з локальною моделлю (Ollama) на вашому комп'ютері; сторінки й виділений текст не надсилаються розробнику.
- **Агент (MCP)** вимкнений за замовчуванням, слухає лише `127.0.0.1` із токеном і автоматично вимикається після простою.
- **Синхронізація** — це шифрована тека на вашому диску чи у сервісі, який ви обираєте самі; розробник доступу не має.
- **Пожертви** — лише показ адреси Solana; браузер нічого не надсилає сам.

### Зберігання та видалення

Дані зберігаються, доки ви їх не видалите, і не передаються розробнику. Ви можете в будь-який час очистити їх у налаштуваннях або видалити теку профілю й застосунок.

### Діти, зміни, контакт

Браузер не збирає дані й не призначений для обробки персональних даних дітей розробником. Зміни політики публікуються в цьому файлі (історія — у git). Питання — [GitHub Issues](https://github.com/ech2corrosionrrd/w3ir-browser/issues).

---

## English

### Summary

W3IR Browser is a desktop browser for Windows that works locally. **The developer operates no servers and receives no telemetry, crash reports, browsing history, passwords, keys or any other user data.** Nothing is sold or shared. There are no W3IR accounts.

### Data processed and where it lives

All data stays on your computer in the profile folder (`%APPDATA%\W3IR Browser`; extra profiles in `profiles\`):

- **Passwords, notes, TOTP secrets and the wallet section (seed, addresses):** `vault.bin`, AES-256-GCM, key derived from your master password; the pepper is protected by Windows DPAPI. Deleted by removing the file.
- **History and bookmarks:** `places.sqlite`, not encrypted, not recorded in incognito windows. Cleared via "Clear data", by time period, or automatically on exit.
- **Cookies, local storage, site cache:** managed by Chromium; cleared the same way.
- **Side-panel notes, settings, session:** local JSON files.
- **GitHub token and sync key (both optional):** protected by DPAPI; not stored if protected storage is unavailable.
- **Crash log:** `crash.log` stays on disk and is never sent; keys, tokens, seed-like word sequences and home-folder paths are redacted.

Deleting the profile folder removes all browser data. No copy exists anywhere else.

### Network transmission

Besides pages you open, the browser itself contacts only: GitHub Releases (update check and download, signature verified before running); `raw.githubusercontent.com` and `malware-filter.gitlab.io` (ad-block rules and threat lists); blockchain RPC nodes (configurable or disableable; only while the wallet is unlocked; they see your IP, public addresses and transactions you send); `api.coingecko.com` (token prices, only if enabled); `api.pwnedpasswords.com` (5-character SHA-1 prefix, only on your explicit action); `api.github.com` (only if you saved a token); IPFS/Arweave gateways (only when you open such an address). These parties see at least your IP address and act under their own policies. When idle, the browser makes no other connections apart from Chromium's `wpad` proxy auto-discovery. The complete list is in [ARCHITECTURE.md](ARCHITECTURE.md) ("Мережеві запити браузера").

### Optional features

The AI assistant uses a local Ollama model; the agent (MCP) is off by default, listens on `127.0.0.1` only with a token and switches off after idle time; sync is an encrypted folder you choose; donations only display a Solana address.

### Retention and deletion

Data is kept until you delete it, and is never transmitted to the developer. You can clear it in settings at any time or remove the profile folder and the application.

### Changes and contact

Changes are published in this file (history in git). Questions: [GitHub Issues](https://github.com/ech2corrosionrrd/w3ir-browser/issues).
