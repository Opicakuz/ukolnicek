<?php
/**
 * Úkolníček – základní knihovna: konfigurace, databáze, pomocné funkce.
 * Discord a notifikace jsou v notify.php.
 */

function cfg(?string $key = null, $default = null)
{
    static $c = null;
    if ($c === null) {
        $file = __DIR__ . '/config.php';
        if (!is_file($file)) {
            http_response_code(500);
            header('Content-Type: text/plain; charset=utf-8');
            exit('Chybí config.php – zkopíruj config.sample.php na config.php a vyplň ho.');
        }
        $c = require $file;
    }
    if ($key === null) {
        return $c;
    }
    return $c[$key] ?? $default;
}

date_default_timezone_set((string) cfg('timezone', 'Europe/Prague'));

/**
 * Kolik dní zůstane člověk přihlášený od poslední návštěvy (config.php: 'session_days', výchozí 30).
 */
function session_days(): int
{
    return max(1, min(365, (int) cfg('session_days', 30)));
}

/**
 * Spustí PHP relaci (přihlášení) tak, aby vydržela celou dobu `session_days`.
 *
 * Proč ne výchozí nastavení PHP: relace se tam mažou po `session.gc_maxlifetime` (obvykle jen 24 minut nečinnosti) a na sdíleném
 * hostingu je k tomu úklid společný pro všechny weby v jednom úložišti, takže přihlášení zmizelo hned po chvíli nečinnosti
 * (telefon v kapse, zavřená karta) a prohlížeč pak ukázal přihlašovací okno nebo „ztrátu spojení“. Proto:
 *  - relace leží ve vlastní složce data/sessions (je z webu zavřená a nikdo cizí ji neuklízí),
 *  - doba života relace i úklidu je `session_days` (+ den navíc),
 *  - cookie se při každé návštěvě přihlášeného obnovuje, takže platí vždy `session_days` od poslední návštěvy.
 * Zbylé odhlašování zvenku dělá už jen Cloudflare Access (jeho „Session Duration“ se nastavuje u Cloudflare, viz README).
 */
function zmrt_session_start(): void
{
    if (session_status() === PHP_SESSION_ACTIVE) {
        return;
    }
    $life = session_days() * 86400;
    $dir  = __DIR__ . '/data/sessions';
    if (!is_dir($dir)) {
        @mkdir($dir, 0700, true);
    }
    if (is_dir($dir) && is_writable($dir)) {
        session_save_path($dir);
    }
    ini_set('session.gc_maxlifetime', (string) ($life + 86400));
    ini_set('session.gc_probability', '1');
    ini_set('session.gc_divisor', '200');     // úklid starých relací občas, ne při každém požadavku
    ini_set('session.use_strict_mode', '1');
    $secure = !empty($_SERVER['HTTPS']) || strtolower((string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https';
    $cookie = [
        'path'     => '/',
        'httponly' => true,
        'samesite' => 'Lax',
        'secure'   => $secure,
    ];
    session_name('ukolnicek');
    session_set_cookie_params(['lifetime' => $life] + $cookie);
    session_start();
    if (!empty($_SESSION['auth']) && !headers_sent()) {
        setcookie(session_name(), session_id(), ['expires' => time() + $life] + $cookie);   // posun konce platnosti: „od poslední návštěvy“
    }
}

function tz(): DateTimeZone
{
    static $z = null;
    return $z ??= new DateTimeZone((string) cfg('timezone', 'Europe/Prague'));
}

function now_iso(): string
{
    return (new DateTimeImmutable('now', tz()))->format('Y-m-d H:i:s');
}

/**
 * PDO, které transakce začíná jako BEGIN IMMEDIATE. Souběžný zápis (např. rozesílání zpráv na pozadí po
 * předchozí akci) pak počká podle busy_timeout a nespadne hned na „database is locked“.
 */
class UkPdo extends PDO
{
    private bool $tx = false;
    private int $depth = 0;

    /**
     * Vnořené transakce jsou SAVEPOINTy: vnější BEGIN IMMEDIATE je jediný, takže se zápisy shlukují do jednoho commitu
     * (na pomalém disku je každý samostatný zápis znát), a chyba uvnitř vrátí jen svou část.
     */
    public function beginTransaction(): bool
    {
        if ($this->depth === 0) {
            $this->exec('BEGIN IMMEDIATE');
        } else {
            $this->exec('SAVEPOINT uk' . $this->depth);
        }
        $this->depth++;
        $this->tx = true;
        return true;
    }

    public function commit(): bool
    {
        if ($this->depth === 0) {
            return true;
        }
        $this->depth--;
        if ($this->depth === 0) {
            $this->tx = false;
            $this->exec('COMMIT');
        } else {
            $this->exec('RELEASE uk' . $this->depth);
        }
        return true;
    }

    public function rollBack(): bool
    {
        if ($this->depth === 0) {
            return true;
        }
        $this->depth--;
        if ($this->depth === 0) {
            $this->tx = false;
            $this->exec('ROLLBACK');
        } else {
            $this->exec('ROLLBACK TO uk' . $this->depth);
            $this->exec('RELEASE uk' . $this->depth);
        }
        return true;
    }

    public function inTransaction(): bool
    {
        return $this->tx;
    }
}

/**
 * Idempotence změn z offline fronty. Vrací null, když se operace má provést (je zapsaná jako rozběhnutá), nebo hotovou odpověď
 * [http, body], když už se jednou provedla (nebo právě běží).
 */
function op_claim(string $id, string $account, string $action): ?array
{
    $pdo = db();
    $now = now_iso();
    $st  = $pdo->prepare("INSERT OR IGNORE INTO ops (op_id, account, action, status, created_at) VALUES (?, ?, ?, 'run', ?)");
    $st->execute([$id, $account, $action, $now]);
    if ($st->rowCount() > 0) {
        return null;
    }
    $q = $pdo->prepare('SELECT account, status, http, response, created_at FROM ops WHERE op_id = ?');
    $q->execute([$id]);
    $row = $q->fetch(PDO::FETCH_ASSOC);
    if (!$row || (string) $row['account'] !== $account) {
        return [409, ['error' => 'Neplatné ID operace.']];
    }
    if ($row['status'] === 'done') {
        $body = json_decode((string) $row['response'], true);
        return [(int) $row['http'], is_array($body) ? $body : ['ok' => true]];
    }
    // Rozběhnutá, ale nedokončená: když od začátku uplynula minuta, předchozí pokus padl a převezme se; jinak běží souběžně.
    if (strtotime((string) $row['created_at']) < time() - 60) {
        $pdo->prepare("UPDATE ops SET created_at = ? WHERE op_id = ? AND status = 'run'")->execute([$now, $id]);
        return null;
    }
    return [409, ['error' => 'Operace právě běží, zkus to za chvíli.', 'retry' => true]];
}

/** Zapíše výsledek operace (chyby serveru 5xx se nezapisují, ať se změna při dalším pokusu provede). */
function op_finish(string $id, int $http, string $json): void
{
    $pdo = db();
    if ($http >= 500) {
        $pdo->prepare('DELETE FROM ops WHERE op_id = ?')->execute([$id]);
        return;
    }
    $pdo->prepare("UPDATE ops SET status = 'done', http = ?, response = ? WHERE op_id = ?")->execute([$http, $json, $id]);
}

/** Změnil úkol po $baseAt někdo jiný než přihlášený? (Offline změny se uplatní vždycky, ale uživatel se dozví, že přepsal cizí práci.) */
function task_foreign_change(int $taskId, string $baseAt, string $actorKind, string $actorName): ?array
{
    $baseAt = str_replace('T', ' ', trim($baseAt));
    if (!preg_match('/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/', $baseAt)) {
        return null;
    }
    $st = db()->prepare("SELECT actor_name, at FROM task_log WHERE task_id = ? AND at > ? AND NOT (actor_kind = ? AND actor_name = ?) AND kind <> 'created' ORDER BY id DESC LIMIT 1");
    $st->execute([$taskId, substr($baseAt, 0, 19), $actorKind, $actorName]);
    $row = $st->fetch(PDO::FETCH_ASSOC);
    return $row ? ['by' => (string) $row['actor_name'], 'at' => (string) $row['at']] : null;
}

function db(): PDO
{
    static $pdo = null;
    if ($pdo) {
        return $pdo;
    }
    $dir = __DIR__ . '/data';
    if (!is_dir($dir)) {
        mkdir($dir, 0775, true);
    }
    $pdo = new UkPdo('sqlite:' . $dir . '/ukolnicek.sqlite', null, null, [
        PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
    $pdo->exec('PRAGMA foreign_keys = ON');
    $pdo->exec('PRAGMA busy_timeout = 5000');
    migrate($pdo);
    return $pdo;
}

function migrate(PDO $pdo): void
{
    $pdo->exec("
    CREATE TABLE IF NOT EXISTS people (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        discord_id TEXT NOT NULL DEFAULT '',
        color TEXT NOT NULL DEFAULT '#6d6e8f'
    );
    CREATE TABLE IF NOT EXISTS categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT '#4573d2',
        position REAL NOT NULL DEFAULT 0,
        collapsed INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        assignee_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
        due_date TEXT,
        position REAL NOT NULL DEFAULT 0,
        completed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tasks_cat ON tasks(category_id, position);
    CREATE TABLE IF NOT EXISTS task_helpers (
        task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        PRIMARY KEY (task_id, person_id)
    );
    CREATE TABLE IF NOT EXISTS task_links (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        url TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        position INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_task_links ON task_links(task_id, position);
    CREATE TABLE IF NOT EXISTS outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        target TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at TEXT NOT NULL,
        sent_at TEXT
    );
    -- Kolo 16: čerstvě založený úkol drží oznámení o zadání, dokud se údaje neustálí (cfg new_task_hold_min); pak odejde jedno s konečnými údaji
    CREATE TABLE IF NOT EXISTS held_notices (
        task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
        due_at TEXT NOT NULL,
        no_dm TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS reminders_sent (
        task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        due_date TEXT NOT NULL,
        stage TEXT NOT NULL,
        sent_at TEXT NOT NULL,
        PRIMARY KEY (task_id, due_date, stage)
    );
    CREATE TABLE IF NOT EXISTS dm_channels (
        discord_id TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS meta (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL DEFAULT ''
    );
    -- Deník příchozích požadavků od Discordu (kliknutí na tlačítka): kdy přišly a jak rychle se odpovědělo. Drží se jen posledních pár desítek.
    CREATE TABLE IF NOT EXISTS dc_hits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        kind TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        ms INTEGER NOT NULL DEFAULT 0,
        ok INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS milestones (
        n INTEGER PRIMARY KEY,
        created_at TEXT NOT NULL
    );
    -- Trvalá historie splnění (pro statistiky a osobní milníky). Záměrně bez cizích klíčů:
    -- smazání úkolu, kategorie nebo člověka historii nemaže, jména a názvy jsou v ní opsané.
    CREATE TABLE IF NOT EXISTS completions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER,
        title TEXT NOT NULL DEFAULT '',
        completed_at TEXT NOT NULL,
        created_at TEXT,
        due_date TEXT,
        category_id INTEGER,
        category_name TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_completions_at ON completions(completed_at);
    CREATE TABLE IF NOT EXISTS completion_people (
        completion_id INTEGER NOT NULL,
        person_id INTEGER NOT NULL,
        person_name TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT 'helper',
        PRIMARY KEY (completion_id, person_id)
    );
    CREATE INDEX IF NOT EXISTS idx_cp_person ON completion_people(person_id);
    CREATE TABLE IF NOT EXISTS person_milestones (
        person_id INTEGER NOT NULL,
        n INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (person_id, n)
    );
    -- Vedoucí s vlastním heslem (úroveň mezi superadminem a praktikantem). Vedoucí je člověk ze seznamu lidí.
    -- Heslo je uložené jen jako hash; pw_ver se s heslem mění, takže se starou relací se po změně nikdo nepřihlásí.
    CREATE TABLE IF NOT EXISTS leaders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        person_id INTEGER NOT NULL UNIQUE REFERENCES people(id) ON DELETE CASCADE,
        password_hash TEXT NOT NULL DEFAULT '',
        pw_ver TEXT NOT NULL DEFAULT '',
        greeting TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        last_login_at TEXT
    );
    -- Komentáře k úkolům. Jméno autora je opsané (přežije odebrání účtu); autor se pozná podle druhu a čísla účtu:
    -- 'super' (0), 'leader' (id vedoucího), 'prak' (id účtu praktikanta, 0 = společné heslo), 'project' (id kategorie).
    CREATE TABLE IF NOT EXISTS comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        author_kind TEXT NOT NULL DEFAULT 'super',
        author_ref INTEGER NOT NULL DEFAULT 0,
        author_name TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL,
        created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_comments_task ON comments(task_id, id);
    -- Zmínky (@) v komentářích; read_at NULL = zmíněný si komentář ještě nepřečetl.
    CREATE TABLE IF NOT EXISTS comment_mentions (
        comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
        person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        read_at TEXT,
        PRIMARY KEY (comment_id, person_id)
    );
    CREATE INDEX IF NOT EXISTS idx_mentions_person ON comment_mentions(person_id, read_at);
    -- Osobní účty praktikantů (zakládá je superadmin). Společné heslo pro praktikanty zůstává vedle nich.
    CREATE TABLE IF NOT EXISTS prak_accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL DEFAULT '',
        pw_ver TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        last_login_at TEXT
    );
    -- Zapamatované zobrazení (filtry, sbalené a skryté kategorie) zvlášť pro každý účet.
    -- account: 'super' | 'leader:ID' | 'prak:ID' (0 = společné heslo) | 'project:ID kategorie'
    CREATE TABLE IF NOT EXISTS user_prefs (
        account TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    -- Podúkoly (odškrtávací seznam uvnitř úkolu).
    CREATE TABLE IF NOT EXISTS subtasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        done INTEGER NOT NULL DEFAULT 0,
        position INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_subtasks_task ON subtasks(task_id, position);
    -- Fotky přiložené k úkolu. Soubory leží v data/photos (z webu zavřeno), tady je jen seznam.
    CREATE TABLE IF NOT EXISTS task_photos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL,
        file TEXT NOT NULL,
        w INTEGER NOT NULL DEFAULT 0,
        h INTEGER NOT NULL DEFAULT 0,
        size INTEGER NOT NULL DEFAULT 0,
        by_name TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_task_photos_task ON task_photos(task_id, id);
    -- Historie změn úkolu. Autor je opsaný (přežije odebrání účtu); detail je hotová česká věta.
    CREATE TABLE IF NOT EXISTS task_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL,
        at TEXT NOT NULL,
        actor_kind TEXT NOT NULL DEFAULT '',
        actor_name TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_task_log_task ON task_log(task_id, id);
    -- Offline fronta: každá odeslaná změna má své ID (hlavička X-Op-Id); co se jednou provedlo, se podruhé už neprovede (zopakuje se jen odpověď).
    CREATE TABLE IF NOT EXISTS ops (
        op_id TEXT PRIMARY KEY,
        account TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'run',
        http INTEGER NOT NULL DEFAULT 0,
        response TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT ''
    );
    -- Šablony úkolů (vedoucí a superadmin). Podúkoly a odkazy jsou uložené jako JSON.
    CREATE TABLE IF NOT EXISTS templates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        subs TEXT NOT NULL DEFAULT '[]',
        links TEXT NOT NULL DEFAULT '[]',
        red_flag INTEGER NOT NULL DEFAULT 0,
        recur_every INTEGER NOT NULL DEFAULT 0,
        recur_unit TEXT NOT NULL DEFAULT '',
        due_days INTEGER,
        created_at TEXT NOT NULL
    );
    -- Odběry kalendáře (ICS): jedna adresa s tajným klíčem na účet (druh 'mine' = moje smrtolajny).
    CREATE TABLE IF NOT EXISTS cal_feeds (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account TEXT NOT NULL,
        kind TEXT NOT NULL,
        token TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        last_fetch_at TEXT,
        UNIQUE (account, kind)
    );
    -- Společný kalendář red flag (Google Kalendář): která událost v Googlu patří ke kterému úkolu a jak vypadala naposledy.
    -- Řádky se po smazání úkolu schválně nemažou – podle nich se pozná, kterou událost je potřeba z kalendáře odstranit.
    CREATE TABLE IF NOT EXISTS gcal_events (
        task_id INTEGER PRIMARY KEY,
        event_id TEXT NOT NULL,
        hash TEXT NOT NULL,
        synced_at TEXT
    );
    -- Kolo 10: balíčky úkolů pro akce (tábor, víkendovka…). Položky jsou JSON: název, popis, podúkoly, posun ve dnech od začátku / konce akce.
    CREATE TABLE IF NOT EXISTS event_packs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        items TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
    );
    -- Akce (tábor, víkendovka…) s datem od–do a úkoly, které k ní patří (tasks.event_id). Vyhodnocení po akci se ukládá k akci
    -- a při plánování další akce stejného druhu se ukáže jako „Z minula“.
    CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        pack_id INTEGER,
        pack_name TEXT NOT NULL DEFAULT '',
        date_from TEXT NOT NULL,
        date_to TEXT NOT NULL,
        category_id INTEGER,
        lead_id INTEGER,
        color TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        retro_good TEXT NOT NULL DEFAULT '',
        retro_next TEXT NOT NULL DEFAULT '',
        retro_at TEXT,
        created_at TEXT NOT NULL,
        deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_events_from ON events(date_from);
    -- Šablony celých kategorií (třeba „Tábor {rok}“): kategorie s úkoly, jejichž smrtolajny jsou ke konkrétním datům (den + měsíc);
    -- šablona se dá založit ručně, nebo se kategorie zakládá sama každý rok (každých pár měsíců) v dopředu zvolený den.
    CREATE TABLE IF NOT EXISTS cat_templates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        cat_name TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT '',
        items TEXT NOT NULL DEFAULT '[]',
        repeat_every INTEGER NOT NULL DEFAULT 0,
        repeat_unit TEXT NOT NULL DEFAULT '',
        repeat_at TEXT NOT NULL DEFAULT '',
        next_run TEXT,
        last_run TEXT,
        last_cat_id INTEGER,
        created_at TEXT NOT NULL
    );
    -- Propojení s vlastním Google účtem (OAuth): jeden řádek na účet úkolníčku, vlastní kalendář „moje smrtolajny“ v Googlu
    CREATE TABLE IF NOT EXISTS gme_accounts (
        account TEXT PRIMARY KEY,
        email TEXT NOT NULL DEFAULT '',
        refresh_token TEXT NOT NULL DEFAULT '',
        access_token TEXT NOT NULL DEFAULT '',
        access_exp INTEGER NOT NULL DEFAULT 0,
        calendar_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        last_ok TEXT,
        last_error TEXT NOT NULL DEFAULT '',
        last_error_at TEXT,
        retry_after INTEGER NOT NULL DEFAULT 0,
        needs_relink INTEGER NOT NULL DEFAULT 0,
        fingerprint TEXT NOT NULL DEFAULT '',
        reconcile_date TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS gme_events (
        account TEXT NOT NULL,
        task_id INTEGER NOT NULL,
        event_id TEXT NOT NULL,
        hash TEXT NOT NULL,
        synced_at TEXT,
        PRIMARY KEY (account, task_id)
    );
    ");

    // Novější sloupce se do starší databáze doplní sami (data zůstanou).
    add_column($pdo, 'people', 'dm_enabled', 'INTEGER NOT NULL DEFAULT 1');   // 0 = soukromé zprávy vypnuté
    add_column($pdo, 'people', 'offered', 'INTEGER NOT NULL DEFAULT 1');      // 0 = nenabízet při zadávání nových úkolů
    add_column($pdo, 'tasks', 'counted', 'INTEGER NOT NULL DEFAULT 0');       // 1 = úkol už je započtený do celkového počtu splněných
    add_column($pdo, 'outbox', 'payload', 'TEXT');                            // JSON s embedem zprávy
    add_column($pdo, 'categories', 'project_password', "TEXT NOT NULL DEFAULT ''");   // heslo k projektu (prázdné = kategorie ho nemá)
    add_column($pdo, 'tasks', 'shared', 'INTEGER NOT NULL DEFAULT 0');        // 1 = úkol vidí i ten, kdo se přihlásil heslem k projektu
    add_column($pdo, 'people', 'category_id', 'INTEGER');                     // NULL = člověk pro celý systém, jinak jen pro tuhle kategorii
    add_column($pdo, 'categories', 'hidden', 'INTEGER NOT NULL DEFAULT 0');           // 1 = kategorie je skrytá (úkoly se dál počítají a připomínají)
    add_column($pdo, 'categories', 'solved', 'INTEGER NOT NULL DEFAULT 0');           // 1 = kategorie je vyřešená (skrytá, nenabízí se u nového úkolu, nepřipomíná se)
    add_column($pdo, 'categories', 'deleted_at', 'TEXT');                             // smazaná kategorie (je v koši, jde obnovit)
    add_column($pdo, 'tasks', 'deleted_at', 'TEXT');                                  // smazaný úkol (je v koši, jde obnovit)
    add_column($pdo, 'tasks', 'deleted_by_cat', 'INTEGER NOT NULL DEFAULT 0');        // 1 = smazán spolu s kategorií
    add_column($pdo, 'categories', 'first_assign_done', 'INTEGER NOT NULL DEFAULT 0');   // 1 = v kategorii už byl někdo poprvé přiřazen jako hlavní řešitel
    add_column($pdo, 'categories', 'praktikant_mode', "TEXT NOT NULL DEFAULT 'tasks'");   // co v kategorii vidí praktikant: 'tasks' = jen úkoly s označením, 'all' = celou kategorii
    add_column($pdo, 'categories', 'project_mode', "TEXT NOT NULL DEFAULT 'marked'");   // co vidí ten, kdo se přihlásí heslem k projektu: 'marked' = jen úkoly s označením, 'all' = celou kategorii
    add_column($pdo, 'tasks', 'praktikant_shared', 'INTEGER NOT NULL DEFAULT 0');            // 1 = úkol vidí i praktikant (platí u kategorie s režimem 'tasks')
    // Obnova zapomenutého hesla vedoucího: jednorázové náhodné heslo (hash), kdy vyprší a kdy se naposledy poslalo
    add_column($pdo, 'leaders', 'reset_hash', "TEXT NOT NULL DEFAULT ''");
    add_column($pdo, 'leaders', 'reset_expires', 'INTEGER NOT NULL DEFAULT 0');
    add_column($pdo, 'leaders', 'reset_sent_at', 'INTEGER NOT NULL DEFAULT 0');
    // Zmínky: 'hold' = člověk si zmínku sám označil jako nepřečtenou (otevření úkolu ji nepřečte), 'pinned_at' = připnuto k vyřešení
    add_column($pdo, 'comment_mentions', 'hold', 'INTEGER NOT NULL DEFAULT 0');
    add_column($pdo, 'comment_mentions', 'pinned_at', 'TEXT');
    // Otázka „Kdo jsi?“ při úplně prvním přihlášení: 1 = tenhle účet už odpověděl (vedoucí a osobní účty praktikantů)
    add_column($pdo, 'leaders', 'intro_done', 'INTEGER NOT NULL DEFAULT 0');
    add_column($pdo, 'prak_accounts', 'intro_done', 'INTEGER NOT NULL DEFAULT 0');
    // Kolo 9: stav „páchání dobra probíhá“, red flag (velmi důležitý úkol) a opakování úkolu
    add_column($pdo, 'tasks', 'in_progress', 'INTEGER NOT NULL DEFAULT 0');
    add_column($pdo, 'tasks', 'red_flag', 'INTEGER NOT NULL DEFAULT 0');
    add_column($pdo, 'tasks', 'recur_every', 'INTEGER NOT NULL DEFAULT 0');     // 0 = úkol se neopakuje
    add_column($pdo, 'tasks', 'recur_unit', "TEXT NOT NULL DEFAULT ''");        // day | week | month | year
    add_column($pdo, 'tasks', 'recur_anchor', 'TEXT');                          // první smrtolajna řady (od ní se počítá, ať měsíce „nesjíždějí“)
    add_column($pdo, 'tasks', 'recur_next_id', 'INTEGER');                      // už vytvořená další smrtolajna řady
    // Kolo 13: čas smrtolajny (HH:MM, nepovinný) a značka, pro kterou smrtolajnu už přišlo oznámení „čas vypršel“ (ve tvaru RRRR-MM-DD HH:MM)
    add_column($pdo, 'tasks', 'due_time', 'TEXT');
    add_column($pdo, 'tasks', 'due_alert', 'TEXT');
    add_column($pdo, 'templates', 'due_time', 'TEXT');   // čas smrtolajny úkolů založených ze šablony (HH:MM, nepovinný)
    // Kolo 10: „čeká na někoho“ (s připomenutím), příslušnost k akci, zprávy s tlačítky / přílohou, týdenní přehled
    add_column($pdo, 'tasks', 'waiting_for', "TEXT NOT NULL DEFAULT ''");       // na koho / na co se čeká (prázdné = úkol nečeká)
    add_column($pdo, 'tasks', 'waiting_until', 'TEXT');                         // kdy se má čekání připomenout (datum)
    add_column($pdo, 'tasks', 'waiting_notified', 'INTEGER NOT NULL DEFAULT 0');   // 1 = připomenutí čekání už odešlo
    add_column($pdo, 'tasks', 'event_id', 'INTEGER');                           // akce, ke které úkol patří
    add_column($pdo, 'tasks', 'event_off', 'INTEGER');                          // posun smrtolajny ve dnech od začátku / konce akce (NULL = smrtolajna je na akci nezávislá)
    add_column($pdo, 'tasks', 'event_anchor', "TEXT NOT NULL DEFAULT 'start'");   // start | end
    add_column($pdo, 'tasks', 'event_retro', 'INTEGER NOT NULL DEFAULT 0');     // 1 = úkol „vyhodnocení akce“
    add_column($pdo, 'outbox', 'components', 'TEXT');                           // JSON s tlačítky / výběry zprávy
    add_column($pdo, 'outbox', 'attach', 'TEXT');                               // JSON {path, name}: soubor, který se pošle jako příloha
    add_column($pdo, 'people', 'weekly', 'INTEGER NOT NULL DEFAULT 0');         // 1 = člověk si zapnul týdenní přehled „co hoří“
    // Kolo 11: šablona úkolu se smrtolajnou ke konkrétnímu datu v časovém bloku (Y:MM-DD | M:DD | W:N), ne „za X dní od založení“
    add_column($pdo, 'templates', 'due_fixed', 'TEXT');
    $pdo->exec('CREATE TABLE IF NOT EXISTS login_fails (ip TEXT NOT NULL, at INTEGER NOT NULL)');
    $pdo->exec('CREATE INDEX IF NOT EXISTS idx_login_fails ON login_fails(ip, at)');

    // Celkový počet splněných úkolů: u staré databáze se založí z už hotových úkolů
    // a dosavadní stovky se označí za „oslavené“, ať nepřijde zpětná lavina zpráv.
    if (!$pdo->query("SELECT 1 FROM meta WHERE k = 'done_total'")->fetchColumn()) {
        $pdo->exec('UPDATE tasks SET counted = 1 WHERE completed_at IS NOT NULL');
        $total = (int) $pdo->query('SELECT COUNT(*) FROM tasks WHERE counted = 1')->fetchColumn();
        $pdo->prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('done_total', ?)")->execute([(string) $total]);
        $ms = $pdo->prepare('INSERT OR IGNORE INTO milestones (n, created_at) VALUES (?, ?)');
        for ($m = 100; $m <= $total; $m += 100) {
            $ms->execute([$m, (new DateTimeImmutable('now', tz()))->format('Y-m-d H:i:s')]);
        }
    }

    // Odběr kalendáře „red flag“ si už vedoucí nevolí (red flag úkoly se samy zapisují do společného kalendáře): dřívější odběry zanikají.
    if (!$pdo->query("SELECT 1 FROM meta WHERE k = 'cal_red_dropped'")->fetchColumn()) {
        $pdo->exec("DELETE FROM cal_feeds WHERE kind = 'red'");
        $pdo->exec("INSERT OR IGNORE INTO meta (k, v) VALUES ('cal_red_dropped', '1')");
    }

    backfill_history($pdo);
    purge_uncompleted_history($pdo);

    // „První přiřazení v kategorii“ (hláška): kategorie, kde už nějaký úkol hlavního řešitele má, se jednou označí
    // za vyřízené, ať se po aktualizaci hláška neukazuje u všech starých kategorií.
    if (!$pdo->query("SELECT 1 FROM meta WHERE k = 'first_assign_v1'")->fetchColumn()) {
        $pdo->exec('UPDATE categories SET first_assign_done = 1 WHERE id IN (SELECT category_id FROM tasks WHERE assignee_id IS NOT NULL)');
        $pdo->exec("INSERT OR IGNORE INTO meta (k, v) VALUES ('first_assign_v1', '1')");
    }

    // „Kdo jsi?“: jednorázové vynulování. První verze se neptala těch, kdo se už přihlásili (a superadmin mohl mít odpovězeno z testování),
    // tahle se po nahrání zeptá úplně všech (vedoucích, osobních praktikantů i superadmina), každého jednou. Od téhle chvíle se jen pamatuje,
    // kdo odpověděl:a; nový účet je ve výchozím stavu „neodpověděl:a“, takže se zeptá při svém prvním přihlášení. Běží jen jednou (meta intro_v2).
    if (!$pdo->query("SELECT 1 FROM meta WHERE k = 'intro_v2'")->fetchColumn()) {
        $pdo->exec('UPDATE leaders SET intro_done = 0');
        $pdo->exec('UPDATE prak_accounts SET intro_done = 0');
        $pdo->exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('super_intro_done', '0')");
        $pdo->exec("INSERT OR IGNORE INTO meta (k, v) VALUES ('intro_v2', '1')");
    }

    $n = (int) $pdo->query('SELECT COUNT(*) FROM categories WHERE deleted_at IS NULL')->fetchColumn();
    if ($n === 0) {
        $pdo->prepare('INSERT INTO categories (name, color, position) VALUES (?, ?, 1)')
            ->execute(['Obecné', '#377D69']);
    }
}

/** Přidá sloupec do tabulky, pokud tam ještě není. */
function add_column(PDO $pdo, string $table, string $column, string $definition): void
{
    foreach ($pdo->query('PRAGMA table_info(' . $table . ')')->fetchAll() as $c) {
        if (strcasecmp((string) $c['name'], $column) === 0) {
            return;
        }
    }
    try {
        $pdo->exec('ALTER TABLE ' . $table . ' ADD COLUMN ' . $column . ' ' . $definition);
    } catch (PDOException $e) {
        // souběžný požadavek mohl sloupec přidat dřív
        if (stripos($e->getMessage(), 'duplicate column') === false) {
            throw $e;
        }
    }
}

function meta_get(string $k, string $default = ''): string
{
    $st = db()->prepare('SELECT v FROM meta WHERE k = ?');
    $st->execute([$k]);
    $v = $st->fetchColumn();
    return $v === false ? $default : (string) $v;
}

function meta_set(string $k, string $v): void
{
    db()->prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)')->execute([$k, $v]);
}

/**
 * Je právě „deset hodin“? Od 21:50 do 22:10 (včetně) v časovém pásmu aplikace. Hláška „Je deset hodin?!“ se ukáže
 * tomu, kdo v tu dobu splní nebo založí úkol. Pro zkoušení jde čas přebít proměnnou prostředí UKOLNICEK_FAKE_TIME=HH:MM.
 */
function ten_oclock(): bool
{
    $fake = getenv('UKOLNICEK_FAKE_TIME');
    $hm   = is_string($fake) && preg_match('/^\d{2}:\d{2}$/', $fake) ? $fake : (new DateTimeImmutable('now', tz()))->format('H:i');
    return $hm >= '21:50' && $hm <= '22:10';
}

/**
 * Má se přihlášenému účtu při přihlášení položit otázka „Kdo jsi?“ (jen poprvé a nikdy víc)?
 * true = ano (účet ještě neodpověděl), false = ne, null = o tom rozhodne prohlížeč (společné heslo praktikantů
 * a heslo k projektu nemají jednoho člověka, který by se dal poznat, takže si to pamatuje prohlížeč).
 * V config.php jde otázku vypnout: 'first_login_question' => false.
 */
function intro_pending(string $kind, int $ref): ?bool
{
    if (!cfg('first_login_question', true)) {
        return false;
    }
    switch ($kind) {
        case 'super':
            return meta_get('super_intro_done', '0') !== '1';
        case 'leader':
        case 'prak':
            if ($kind === 'prak' && $ref <= 0) {
                return null;
            }
            $st = db()->prepare('SELECT intro_done FROM ' . ($kind === 'leader' ? 'leaders' : 'prak_accounts') . ' WHERE id = ?');
            $st->execute([$ref]);
            $v = $st->fetchColumn();
            return $v === false ? false : (int) $v !== 1;
    }
    return null;   // heslo k projektu
}

/**
 * Kam se zapisují odpovědi na „Kdo jsi?“ (textový soubor na serveru). Výchozí je data/kdo-jsi.txt: složka data/ je z webu zavřená
 * a majitel si soubor stáhne přes FTP. V config.php jde cestu změnit ('first_login_answers_file' => 'data/jiny.txt'),
 * prázdný řetězec = odpovědi se nikam nezapisují. Vrací prázdný řetězec, když se nezapisuje (i když je otázka vypnutá).
 */
function intro_log_file(): string
{
    if (!cfg('first_login_question', true)) {
        return '';
    }
    $f = trim((string) cfg('first_login_answers_file', 'data/kdo-jsi.txt'));
    if ($f === '') {
        return '';
    }
    return preg_match('~^(/|[A-Za-z]:[\\/])~', $f) ? $f : __DIR__ . '/' . $f;
}

/** Odpověď na „Kdo jsi?“ očištěná od řídicích znaků a zkrácená na 500 znaků (jako pole ve formuláři). */
function intro_clean_answer($v): string
{
    $v = str_replace(["\r\n", "\r"], "\n", is_string($v) ? $v : '');
    $v = preg_replace('/[^\P{Cc}\n\t]/u', '', $v) ?? '';
    $v = trim($v);
    return function_exists('mb_substr') ? mb_substr($v, 0, 500) : substr($v, 0, 500);
}

/**
 * Připíše odpověď na konec textového souboru: datum, kdo odpověděl:a (jméno a role) a samotný text.
 * Další řádky odpovědi jsou odsazené, aby si nikdo nemohl podvrhnout falešný záznam.
 * Vrací false, když se zápis nepovedl (soubor nejde vytvořit nebo je jen ke čtení).
 */
function intro_log(string $kind, string $name, string $answer): bool
{
    $file = intro_log_file();
    if ($file === '' || $answer === '') {
        return true;   // není co nebo kam zapisovat
    }
    $roles = ['super' => 'superadmin', 'leader' => 'vedoucí', 'prak' => 'praktikant', 'project' => 'heslo k projektu'];
    $name  = trim((string) preg_replace('/\s+/u', ' ', $name));
    $lines = preg_split('/\n/', $answer) ?: [$answer];
    $entry = '[' . (new DateTimeImmutable('now', tz()))->format('d. m. Y, H:i') . '] ' . ($name !== '' ? $name : '?') . ' (' . ($roles[$kind] ?? $kind) . ")\n"
        . '  ' . implode("\n  ", $lines) . "\n\n";
    $dir = dirname($file);
    if (!is_dir($dir)) {
        @mkdir($dir, 0755, true);
    }
    $ok = @file_put_contents($file, $entry, FILE_APPEND | LOCK_EX) !== false;
    if (!$ok) {
        error_log('úkolníček: odpověď na „Kdo jsi?“ se nepodařilo zapsat do ' . $file);
    }
    return $ok;
}

/**
 * Přepne u účtu příznak „už odpověděl:a na Kdo jsi?“. Vrací true, když se příznak opravdu změnil
 * (atomicky, takže dvojí odeslání odpověď nezapíše dvakrát). Společná hesla příznak na serveru nemají, tam je to vždy true.
 */
function intro_set(string $kind, int $ref, bool $done): bool
{
    $v = $done ? 1 : 0;
    switch ($kind) {
        case 'super':
            if ((meta_get('super_intro_done', '0') === '1') === $done) {
                return false;
            }
            meta_set('super_intro_done', (string) $v);
            return true;
        case 'leader':
        case 'prak':
            if ($kind === 'prak' && $ref <= 0) {
                return true;
            }
            $st = db()->prepare('UPDATE ' . ($kind === 'leader' ? 'leaders' : 'prak_accounts') . ' SET intro_done = ? WHERE id = ? AND intro_done <> ?');
            $st->execute([$v, $ref, $v]);
            return $st->rowCount() > 0;
    }
    return true;   // heslo k projektu
}

/** Účet odpověděl na „Kdo jsi?“, příště už se neptáme. Vrací true, když to bylo poprvé (a odpověď se tedy má zapsat). */
function intro_mark(string $kind, int $ref): bool
{
    return intro_set($kind, $ref, true);
}

/**
 * Poprvé v téhle kategorii dostal někdo úkol jako hlavní řešitel? Vrátí true právě jednou za kategorii
 * (atomicky, ať se hláška při souběžných změnách neukáže dvakrát).
 */
function claim_first_assign(int $catId): bool
{
    $st = db()->prepare('UPDATE categories SET first_assign_done = 1 WHERE id = ? AND first_assign_done = 0');
    $st->execute([$catId]);
    return $st->rowCount() > 0;
}

/** Každý, kdo splní 50, 100, 150… úkolů (jako hlavní pachatel i spolupachatel), dostane osobní oslavu. */
const PERSONAL_STEP = 50;
/** U každé pětistovky (500, 1000…) se navíc oslavuje před všemi na Discordu. */
const PERSONAL_BIG_STEP = 500;

/**
 * Při první aktualizaci na verzi se statistikami založí historii splnění ze stávajících úkolů
 * (jen jednou) a už dosažené osobní milníky označí za oslavené, ať nepřijde zpětná lavina oslav.
 */
function backfill_history(PDO $pdo): void
{
    if ($pdo->query("SELECT 1 FROM meta WHERE k = 'history_v1'")->fetchColumn()) {
        return;
    }
    $pdo->beginTransaction();   // souběžný požadavek počká a pak už uvidí hotovo
    try {
        if ($pdo->query("SELECT 1 FROM meta WHERE k = 'history_v1'")->fetchColumn()) {
            $pdo->commit();
            return;
        }
        $now  = (new DateTimeImmutable('now', tz()))->format('Y-m-d H:i:s');
        $cats = [];
        foreach ($pdo->query('SELECT id, name FROM categories')->fetchAll() as $c) {
            $cats[(int) $c['id']] = (string) $c['name'];
        }
        $names = [];
        foreach ($pdo->query('SELECT id, name FROM people')->fetchAll() as $p) {
            $names[(int) $p['id']] = (string) $p['name'];
        }
        $helpers = [];
        foreach ($pdo->query('SELECT task_id, person_id FROM task_helpers ORDER BY person_id')->fetchAll() as $h) {
            $helpers[(int) $h['task_id']][] = (int) $h['person_id'];
        }
        $insC = $pdo->prepare('INSERT INTO completions (task_id, title, completed_at, created_at, due_date, category_id, category_name) VALUES (?, ?, ?, ?, ?, ?, ?)');
        $insP = $pdo->prepare('INSERT OR IGNORE INTO completion_people (completion_id, person_id, person_name, role) VALUES (?, ?, ?, ?)');
        $perPerson = [];
        $rows = $pdo->query(
            'SELECT id, title, assignee_id, due_date, category_id, created_at, COALESCE(completed_at, updated_at) AS at
             FROM tasks WHERE counted = 1 ORDER BY at, id'
        )->fetchAll();
        foreach ($rows as $t) {
            $cid = $t['category_id'] === null ? null : (int) $t['category_id'];
            $insC->execute([(int) $t['id'], $t['title'], $t['at'], $t['created_at'], $t['due_date'], $cid, $cid !== null ? ($cats[$cid] ?? '') : '']);
            $completion = (int) $pdo->lastInsertId();
            $roles = [];
            if ($t['assignee_id'] !== null) {
                $roles[(int) $t['assignee_id']] = 'main';
            }
            foreach ($helpers[(int) $t['id']] ?? [] as $pid) {
                $roles[$pid] ??= 'helper';
            }
            foreach ($roles as $pid => $role) {
                if (!isset($names[$pid])) {
                    continue;
                }
                $insP->execute([$completion, $pid, $names[$pid], $role]);
                $perPerson[$pid] = ($perPerson[$pid] ?? 0) + 1;
            }
        }
        $insM = $pdo->prepare('INSERT OR IGNORE INTO person_milestones (person_id, n, created_at) VALUES (?, ?, ?)');
        foreach ($perPerson as $pid => $cnt) {
            for ($m = PERSONAL_STEP; $m <= $cnt; $m += PERSONAL_STEP) {
                $insM->execute([$pid, $m, $now]);
            }
        }
        $pdo->prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('history_v1', ?)")->execute([$now]);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
}

/**
 * Smaže záznamy historie splnění podle podmínky na tabulku completions (např. 'task_id = ?') i lidi, kteří k nim patří.
 * Volat uvnitř transakce.
 */
function forget_completions(PDO $pdo, string $where, array $args): void
{
    $pdo->prepare('DELETE FROM completion_people WHERE completion_id IN (SELECT id FROM completions WHERE ' . $where . ')')->execute($args);
    $pdo->prepare('DELETE FROM completions WHERE ' . $where)->execute($args);
}

/**
 * Jednorázový úklid po změně pravidla „odznačený úkol se ze statistik odebere“: dřív úkol, který se vrátil na nehotový,
 * ve statistikách zůstal a počítal se dál. Takové zbylé záznamy (úkol se počítá, ale není splněný) se tady odeberou
 * z historie i z celkového počtu. Před úklidem se uloží záloha databáze. Už oslavené milníky zůstávají.
 */
function purge_uncompleted_history(PDO $pdo): void
{
    if ($pdo->query("SELECT 1 FROM meta WHERE k = 'uncount_v1'")->fetchColumn()) {
        return;
    }
    $ghosts = $pdo->query('SELECT id FROM tasks WHERE counted = 1 AND completed_at IS NULL')->fetchAll(PDO::FETCH_COLUMN);
    if ($ghosts) {
        backup_database($pdo, 'pred-uklidem');
    }
    $pdo->beginTransaction();
    try {
        if ($pdo->query("SELECT 1 FROM meta WHERE k = 'uncount_v1'")->fetchColumn()) {
            $pdo->commit();
            return;
        }
        $ghosts = $pdo->query('SELECT id FROM tasks WHERE counted = 1 AND completed_at IS NULL')->fetchAll(PDO::FETCH_COLUMN);
        foreach ($ghosts as $id) {
            forget_completions($pdo, 'task_id = ?', [(int) $id]);
        }
        if ($ghosts) {
            $pdo->exec('UPDATE tasks SET counted = 0 WHERE counted = 1 AND completed_at IS NULL');
            $cur = (int) ($pdo->query("SELECT v FROM meta WHERE k = 'done_total'")->fetchColumn() ?: 0);
            $pdo->prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('done_total', ?)")->execute([(string) max(0, $cur - count($ghosts))]);
        }
        $pdo->prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('uncount_v1', ?)")->execute([(string) count($ghosts)]);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
}

/**
 * Úkol se vrátil na nehotový: odebere ho ze statistik (záznam v historii splnění), z celkového počtu
 * a odznačí „započteno“, takže se při dalším splnění započítá znovu. Už oslavené milníky zůstávají
 * (každý se oslavuje jen jednou, ať se s úkolem přepíná, jak chce).
 * Vrací true, když se něco odebralo.
 */
function uncount_completion(int $taskId): bool
{
    $pdo = db();
    $pdo->beginTransaction();
    try {
        $u = $pdo->prepare('UPDATE tasks SET counted = 0 WHERE id = ? AND counted = 1');
        $u->execute([$taskId]);
        if ($u->rowCount() !== 1) {
            $pdo->commit();
            return false;
        }
        meta_set('done_total', (string) max(0, (int) meta_get('done_total', '0') - 1));
        forget_completions($pdo, 'task_id = ?', [$taskId]);
        $pdo->commit();
        return true;
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
}

/**
 * Záloha databáze do složky data/ (před hromadným mazáním a úklidem; složka je z webu zavřená).
 * Drží se posledních 10 záloh. Vrací název souboru, nebo null, když se zálohovat nepovedlo.
 */
function backup_database(PDO $pdo, string $label): ?string
{
    $dir  = __DIR__ . '/data';
    $name = 'zaloha-' . (preg_replace('/[^a-z0-9-]/', '', strtolower($label)) ?: 'db') . '-' . (new DateTimeImmutable('now', tz()))->format('Ymd-His') . '.sqlite';
    $path = $dir . '/' . $name;
    try {
        $pdo->exec('VACUUM INTO ' . $pdo->quote($path));
    } catch (Throwable $e) {
        try {
            $pdo->exec('PRAGMA wal_checkpoint(TRUNCATE)');
        } catch (Throwable $e2) {
            // nevadí
        }
        if (!@copy($dir . '/ukolnicek.sqlite', $path)) {
            return null;
        }
    }
    if (!is_file($path)) {
        return null;
    }
    $files = glob($dir . '/zaloha-*.sqlite') ?: [];
    usort($files, fn($a, $b) => (@filemtime($b) ?: 0) <=> (@filemtime($a) ?: 0) ?: strcmp($b, $a));
    foreach (array_slice($files, 10) as $old) {
        @unlink($old);
    }
    return $name;
}

/**
 * Hromadné promazání (jen správce s heslem). Před ním se uloží záloha databáze. Rozsah:
 *  'stats' – vynuluje statistiky a počítadlo (historie splnění, osobní i celkové milníky); úkoly zůstanou
 *  'done'  – navíc nenávratně smaže všechny splněné úkoly
 *  'all'   – navíc smaže všechny úkoly (i z koše) a kategorie z koše; kategorie a lidé zůstanou
 * Vrací ['backup' => název zálohy|null, 'tasks' => počet smazaných úkolů, 'completions' => počet smazaných záznamů historie].
 */
function data_reset(string $scope): array
{
    $pdo    = db();
    $backup = backup_database($pdo, 'pred-promazanim');
    $pdo->beginTransaction();
    try {
        $res = ['backup' => $backup, 'tasks' => 0, 'completions' => (int) $pdo->query('SELECT COUNT(*) FROM completions')->fetchColumn()];
        foreach (['completion_people', 'completions', 'person_milestones', 'milestones'] as $table) {
            $pdo->exec('DELETE FROM ' . $table);
        }
        meta_set('done_total', '0');
        if ($scope === 'done') {
            $res['tasks'] = (int) $pdo->query('SELECT COUNT(*) FROM tasks WHERE completed_at IS NOT NULL')->fetchColumn();
            delete_tasks_where('completed_at IS NOT NULL', []);
        } elseif ($scope === 'all') {
            $res['tasks'] = (int) $pdo->query('SELECT COUNT(*) FROM tasks')->fetchColumn();
            delete_tasks_where('1 = 1', []);
            foreach ($pdo->query('SELECT id FROM categories WHERE deleted_at IS NOT NULL')->fetchAll(PDO::FETCH_COLUMN) as $cid) {
                retire_local_people((int) $cid, true);
                $pdo->prepare('DELETE FROM categories WHERE id = ?')->execute([(int) $cid]);
            }
        }
        // Počítání začíná od nuly: už hotové úkoly, které zůstaly, se nepočítají (a nepřičtou se ani při odznačení).
        $pdo->exec('UPDATE tasks SET counted = CASE WHEN completed_at IS NULL THEN 0 ELSE 1 END');
        $pdo->commit();
        return $res;
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
}

/**
 * Započítá právě splněný úkol (každý úkol jen jednou – opakované splnění téhož úkolu bez vrácení
 * počet nezkreslí; vrácený úkol se ze statistik odebere, viz uncount_completion), zapíše ho do historie a zjistí oslavy.
 * Vrací null, když už byl úkol započítán dřív, jinak
 *  ['total' => nový celkový počet,
 *   'milestone' => true, pokud je to další celá stovka, která ještě nebyla oslavena,
 *   'personal' => [['person_id','name','n','big'], …] lidé, kterým tímhle úkolem právě padl osobní milník].
 */
function count_completion(int $taskId): ?array
{
    $pdo  = db();
    $task = get_task($taskId);
    if (!$task) {
        return null;
    }
    $pdo->beginTransaction();
    try {
        $u = $pdo->prepare('UPDATE tasks SET counted = 1 WHERE id = ? AND counted = 0');
        $u->execute([$taskId]);
        if ($u->rowCount() !== 1) {
            $pdo->commit();
            return null;
        }
        $total = (int) meta_get('done_total', '0') + 1;
        meta_set('done_total', (string) $total);
        $milestone = false;
        if ($total % 100 === 0) {
            $m = $pdo->prepare('INSERT OR IGNORE INTO milestones (n, created_at) VALUES (?, ?)');
            $m->execute([$total, now_iso()]);
            $milestone = $m->rowCount() === 1;
        }

        // Historie: opsaný úkol, kategorie i jména (přežije smazání úkolu, kategorie i člověka)
        $cat = get_category((int) $task['category_id']);
        $pdo->prepare('INSERT INTO completions (task_id, title, completed_at, created_at, due_date, category_id, category_name) VALUES (?, ?, ?, ?, ?, ?, ?)')
            ->execute([$taskId, $task['title'], $task['completed_at'] ?: now_iso(), $task['created_at'], $task['due_date'],
                $cat ? (int) $cat['id'] : null, $cat ? (string) $cat['name'] : '']);
        $completion = (int) $pdo->lastInsertId();

        $roles = [];
        if ($task['assignee_id']) {
            $roles[(int) $task['assignee_id']] = 'main';
        }
        foreach ($task['helpers'] as $pid) {
            $roles[(int) $pid] ??= 'helper';
        }
        $personal = [];
        $insP  = $pdo->prepare('INSERT OR IGNORE INTO completion_people (completion_id, person_id, person_name, role) VALUES (?, ?, ?, ?)');
        $count = $pdo->prepare('SELECT COUNT(*) FROM completion_people WHERE person_id = ?');
        $insM  = $pdo->prepare('INSERT OR IGNORE INTO person_milestones (person_id, n, created_at) VALUES (?, ?, ?)');
        foreach ($roles as $pid => $role) {
            $p = get_person($pid);
            if (!$p) {
                continue;
            }
            $insP->execute([$completion, $pid, $p['name'], $role]);
            $count->execute([$pid]);
            $n = (int) $count->fetchColumn();
            if ($n > 0 && $n % PERSONAL_STEP === 0) {
                $insM->execute([$pid, $n, now_iso()]);
                if ($insM->rowCount() === 1) {   // každý milník se oslaví jen jednou
                    $personal[] = ['person_id' => $pid, 'name' => $p['name'], 'n' => $n, 'big' => $n % PERSONAL_BIG_STEP === 0];
                }
            }
        }
        $pdo->commit();
        return ['total' => $total, 'milestone' => $milestone, 'personal' => $personal];
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
}

/* ------------------------------------------------------------------ */
/*  Validace a drobné pomůcky                                          */
/* ------------------------------------------------------------------ */

function valid_date(?string $d): bool
{
    if ($d === null || !preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $d, $m)) {
        return false;
    }
    return checkdate((int) $m[2], (int) $m[3], (int) $m[1]);
}

function valid_color(?string $c): bool
{
    return is_string($c) && (bool) preg_match('/^#[0-9a-fA-F]{6}$/', $c);
}

function clean_text($v, int $max): string
{
    $v = trim((string) $v);
    return mb_substr($v, 0, $max);
}

const MAX_LINKS = 20;

/**
 * Zkontroluje a upraví webovou adresu odkazu. Povolené jsou jen http:// a https://
 * (adresa bez schématu, např. „oddiltitio.cz/grafika“, dostane https://).
 * Vrací null, když adresa není v pořádku (javascript:, data:, mailto: … se odmítají).
 */
function normalize_url($raw): ?string
{
    $u = trim((string) $raw);
    if ($u === '' || !mb_check_encoding($u, 'UTF-8') || mb_strlen($u) > 2000) {
        return null;
    }
    if (preg_match('/[\s<>"`\x00-\x1f\x7f]/u', $u)) {
        return null;
    }
    $hadScheme = (bool) preg_match('~^https?://~i', $u);
    if (!$hadScheme) {
        // jiné schéma (javascript:, mailto:, data:, ftp: …) nepustíme; „host:port“ schéma není
        if (preg_match('~^[a-z][a-z0-9+.\-]*:~i', $u) && !preg_match('~^[^/\s:?#]+:\d+(?:[/?#]|$)~', $u)) {
            return null;
        }
        $u = 'https://' . ltrim($u, '/');
    }
    $p = parse_url($u);
    if (!$p || !in_array(strtolower((string) ($p['scheme'] ?? '')), ['http', 'https'], true)) {
        return null;
    }
    if (empty($p['host']) || isset($p['user']) || isset($p['pass'])) {
        return null;
    }
    $host = (string) $p['host'];
    if (!preg_match('/^(\[[0-9a-f:.]+\]|[\p{L}\p{N}]([\p{L}\p{N}.\-]*[\p{L}\p{N}])?)$/iu', $host)) {
        return null;
    }
    if (!$hadScheme && strpos($host, '.') === false && strtolower($host) !== 'localhost') {
        return null;   // holé slovo („ahoj“) není webová adresa
    }
    return $u;
}

/**
 * Vyčistí seznam odkazů z API. Vrací [odkazy, chyba] – při chybě je odkazy null.
 * Položka může být pole {url, title} nebo jen text s adresou.
 */
function clean_links($raw): array
{
    if (!is_array($raw)) {
        return [null, 'Odkazy mají být seznam.'];
    }
    if (count($raw) > MAX_LINKS * 2) {
        return [null, 'Nejvýše ' . MAX_LINKS . ' odkazů u jednoho úkolu.'];
    }
    $out  = [];
    $seen = [];
    foreach ($raw as $l) {
        $url   = is_array($l) ? (string) ($l['url'] ?? '') : (string) $l;
        $title = is_array($l) ? (string) ($l['title'] ?? '') : '';
        $norm  = normalize_url($url);
        if ($norm === null) {
            return [null, 'Odkaz „' . mb_substr(trim($url), 0, 60) . '“ není platná webová adresa (musí začínat http:// nebo https://).'];
        }
        if (isset($seen[$norm])) {
            continue;
        }
        $seen[$norm] = true;
        $title = clean_text(preg_replace('/[\x00-\x1f\x7f]+/u', ' ', $title), 100);
        $out[] = ['url' => $norm, 'title' => $title];
    }
    if (count($out) > MAX_LINKS) {
        return [null, 'Nejvýše ' . MAX_LINKS . ' odkazů u jednoho úkolu.'];
    }
    return [$out, null];
}

/** Nahradí odkazy úkolu novým seznamem (už vyčištěným přes clean_links). */
function set_links(int $taskId, array $links): void
{
    $pdo = db();
    $pdo->prepare('DELETE FROM task_links WHERE task_id = ?')->execute([$taskId]);
    $ins = $pdo->prepare('INSERT INTO task_links (task_id, url, title, position) VALUES (?, ?, ?, ?)');
    foreach (array_values($links) as $i => $l) {
        $ins->execute([$taskId, $l['url'], $l['title'], $i + 1]);
    }
}

function get_links(int $taskId): array
{
    $st = db()->prepare('SELECT url, title FROM task_links WHERE task_id = ? ORDER BY position, id');
    $st->execute([$taskId]);
    return $st->fetchAll();
}

function days_until(string $date): int
{
    $today = new DateTimeImmutable('today', tz());
    $d     = new DateTimeImmutable($date . ' 00:00:00', tz());
    return (int) $today->diff($d)->format('%r%a');
}

/**
 * Čas smrtolajny z vstupu: null = žádný (prázdné), false = neplatný, jinak „HH:MM“ (s nulou na začátku).
 */
function parse_due_time($v)
{
    if ($v === null || $v === false) {
        return null;
    }
    $s = trim((string) $v);
    if ($s === '') {
        return null;
    }
    if (!preg_match('/^([01]?\d|2[0-3])[:.]([0-5]\d)$/', $s, $m)) {
        return false;
    }
    return sprintf('%02d:%02d', (int) $m[1], (int) $m[2]);
}

/** Smrtolajna úkolu s časem, když ho má: „po 07. 12. 2026, 18:00“ (jinak jen datum). */
function fmt_due(array $t): string
{
    $d = (string) ($t['due_date'] ?? '');
    if ($d === '') {
        return '';
    }
    $tm = (string) ($t['due_time'] ?? '');
    return fmt_date($d) . ($tm !== '' ? ', ' . $tm : '');
}

/** Okamžik smrtolajny („RRRR-MM-DD HH:MM“), jen když má úkol datum i čas; jinak null. */
function due_stamp(array $t): ?string
{
    $d = (string) ($t['due_date'] ?? '');
    $tm = (string) ($t['due_time'] ?? '');
    return ($d !== '' && $tm !== '') ? $d . ' ' . $tm : null;
}

/**
 * Po změně smrtolajny (založení, úprava, posun akce, opakování): smrtolajna, která už uplynula, se nemá hlásit zpětně,
 * proto se označí jako oznámená. Budoucí zůstane „ve střehu“ (due_alert prázdné) a hlásí se v její čas.
 */
function due_alert_arm(int $taskId): void
{
    $pdo = db();
    $st = $pdo->prepare('SELECT due_date, due_time FROM tasks WHERE id = ?');
    $st->execute([$taskId]);
    $r = $st->fetch();
    if (!$r) {
        return;
    }
    $stamp = due_stamp($r);
    $mark  = ($stamp !== null && $stamp <= (new DateTimeImmutable('now', tz()))->format('Y-m-d H:i')) ? $stamp : null;
    $pdo->prepare('UPDATE tasks SET due_alert = ? WHERE id = ?')->execute([$mark, $taskId]);
}

function fmt_date(?string $date): string
{
    if (!$date) {
        return '';
    }
    $d   = new DateTimeImmutable($date . ' 00:00:00', tz());
    $dow = ['ne', 'po', 'út', 'st', 'čt', 'pá', 'so'][(int) $d->format('w')];
    return $dow . ' ' . $d->format('d. m. Y');
}

function rel_days(int $n): string
{
    if ($n === 0) {
        return 'dnes';
    }
    if ($n === 1) {
        return 'zítra';
    }
    if ($n > 1) {
        return 'za ' . $n . ($n <= 4 ? ' dny' : ' dní');
    }
    $a = -$n;
    return 'před ' . $a . ($a === 1 ? ' dnem' : ' dny');
}

/* ------------------------------------------------------------------ */
/*  Načtení dat                                                        */
/* ------------------------------------------------------------------ */

/**
 * Data pro stránku. Bez parametru (hlavní heslo) vrací všechno. S $onlyCat (přihlášení heslem k projektu)
 * vrací jen tu kategorii a v ní jen úkoly označené jako viditelné; z lidí jen lidi té kategorie a ty,
 * kdo jsou na viditelných úkolech (bez Discord ID a nastavení, pokud nejsou z této kategorie),
 * a žádná celková čísla ani nastavení Discordu.
 * S $praktikant (přihlášení heslem pro praktikanty) vrací kategorie, které správce zpřístupnil celé, a u ostatních
 * jen úkoly s označením „vidí praktikant“; lidi jen na viditelných úkolech, jen jméno a barvu.
 */
function fetch_state(?int $onlyCat = null, bool $praktikant = false, ?array $me = null, ?string $account = null): array
{
    $pdo        = db();
    $project    = $onlyCat !== null;
    $restricted = $project || $praktikant;
    // $me = kdo je přihlášený: kind super|leader|prak|project, ref (číslo účtu), name a u vedoucího person_id
    $me         = $me ?? ['kind' => $restricted ? ($project ? 'project' : 'prak') : 'super', 'ref' => 0, 'person_id' => null, 'name' => 'Superadmin'];
    $isLeader   = $me['kind'] === 'leader';
    $hasPerson  = !$restricted && !empty($me['person_id']);   // vedoucí (a superadmin, který si zvolil „svého“ člověka) smí být zmíněn

    $cats = $pdo->query('SELECT id, name, color, position, collapsed, hidden, solved, project_password, praktikant_mode, project_mode FROM categories WHERE deleted_at IS NULL ORDER BY position, id')->fetchAll();

    $helpers = [];
    foreach ($pdo->query('SELECT task_id, person_id FROM task_helpers')->fetchAll() as $h) {
        $helpers[(int) $h['task_id']][] = (int) $h['person_id'];
    }

    $links = [];
    foreach ($pdo->query('SELECT task_id, url, title FROM task_links ORDER BY task_id, position, id')->fetchAll() as $l) {
        $links[(int) $l['task_id']][] = ['url' => $l['url'], 'title' => $l['title']];
    }

    $where = '';
    if ($project) {
        // Heslo k projektu: označené úkoly kategorie, nebo (když to správce zapnul) všechny její úkoly včetně nově vzniklých.
        $where = ' AND category_id = ' . (int) $onlyCat . " AND (shared = 1 OR (SELECT project_mode FROM categories WHERE id = " . (int) $onlyCat . ") = 'all')";
    } elseif ($praktikant) {
        $where = " AND (praktikant_shared = 1 OR category_id IN (SELECT id FROM categories WHERE praktikant_mode = 'all'))";
    }
    if ($restricted) {
        $where .= ' AND category_id NOT IN (SELECT id FROM categories WHERE solved = 1)';   // vyřešená kategorie se omezeným rolím nezobrazuje vůbec
    }
    $sql = 'SELECT id, category_id, title, description, assignee_id, due_date, due_time, position, completed_at, created_at, updated_at, counted, shared, praktikant_shared,
        in_progress, red_flag, recur_every, recur_unit, waiting_for, waiting_until, waiting_notified, event_id, event_retro
        FROM tasks WHERE deleted_at IS NULL' . $where . ' ORDER BY category_id, position, id';
    $tasks = $pdo->query($sql)->fetchAll();
    // Komentáře: počet u každého úkolu (vidí je všechny role, ale jen u úkolů, které smějí vidět) a u vedoucího
    // i to, kolik zmínek jeho osoby u úkolu ještě nečetl.
    $commentCount = [];
    $unread       = [];
    $pinnedN      = [];
    foreach ($pdo->query('SELECT task_id, COUNT(*) AS n FROM comments GROUP BY task_id')->fetchAll() as $r) {
        $commentCount[(int) $r['task_id']] = (int) $r['n'];
    }
    if ($hasPerson) {
        $st = $pdo->prepare('SELECT c.task_id, SUM(CASE WHEN m.read_at IS NULL THEN 1 ELSE 0 END) AS n, SUM(CASE WHEN m.pinned_at IS NOT NULL THEN 1 ELSE 0 END) AS p
            FROM comment_mentions m JOIN comments c ON c.id = m.comment_id
            WHERE m.person_id = ? GROUP BY c.task_id');
        $st->execute([(int) $me['person_id']]);
        foreach ($st->fetchAll() as $r) {
            $unread[(int) $r['task_id']]  = (int) $r['n'];
            $pinnedN[(int) $r['task_id']] = (int) $r['p'];
        }
    }
    $subs = [];
    foreach ($pdo->query('SELECT task_id, id, text, done FROM subtasks ORDER BY task_id, position, id')->fetchAll() as $r) {
        $subs[(int) $r['task_id']][] = ['id' => (int) $r['id'], 'text' => (string) $r['text'], 'done' => (int) $r['done'] === 1];
    }
    $photos = [];
    foreach ($pdo->query('SELECT task_id, id, w, h, by_name, created_at FROM task_photos ORDER BY task_id, id')->fetchAll() as $r) {
        $photos[(int) $r['task_id']][] = ['id' => (int) $r['id'], 'w' => (int) $r['w'], 'h' => (int) $r['h'], 'by' => (string) $r['by_name'], 'at' => (string) $r['created_at']];
    }
    $taskCats = [];
    foreach ($tasks as &$t) {
        $t['id']          = (int) $t['id'];
        $t['counted']     = (int) $t['counted'] === 1;
        $t['shared']      = (int) $t['shared'] === 1;
        $t['praktikant_shared'] = (int) $t['praktikant_shared'] === 1;
        $t['category_id'] = (int) $t['category_id'];
        $t['assignee_id'] = $t['assignee_id'] === null ? null : (int) $t['assignee_id'];
        $t['position']    = (float) $t['position'];
        $t['helpers']     = $helpers[$t['id']] ?? [];
        $t['links']       = $links[$t['id']] ?? [];
        $t['comments'] = $commentCount[$t['id']] ?? 0;
        $t['in_progress'] = (int) $t['in_progress'] === 1 && $t['completed_at'] === null;   // splněný úkol už nic „neprobíhá“
        $t['red_flag']    = (int) $t['red_flag'] === 1;
        // „Čeká na někoho“: splněný úkol už nečeká (a čekající úkol není „rozdělaný“)
        $t['waiting_for']      = $t['completed_at'] === null ? (string) $t['waiting_for'] : '';
        $t['waiting_until']    = $t['waiting_for'] !== '' ? $t['waiting_until'] : null;
        $t['waiting_notified'] = $t['waiting_for'] !== '' && (int) $t['waiting_notified'] === 1;
        // Akce vidí a spravují jen vedoucí a superadmin (omezené role o ní nevědí)
        if ($restricted) {
            unset($t['event_id'], $t['event_retro']);
        } else {
            $t['event_id']    = $t['event_id'] === null ? null : (int) $t['event_id'];
            $t['event_retro'] = (int) $t['event_retro'] === 1;
        }
        $t['subs']        = $subs[$t['id']] ?? [];
        $t['photos']      = $photos[$t['id']] ?? [];
        // Opakování vidí a mění jen vedoucí a superadmin (omezené role dostanou jen nulu)
        $t['recur']       = (!$restricted && (int) $t['recur_every'] > 0) ? ['every' => (int) $t['recur_every'], 'unit' => (string) $t['recur_unit']] : null;
        unset($t['recur_every'], $t['recur_unit']);
        if ($hasPerson) {
            $t['unread'] = $unread[$t['id']] ?? 0;
            $t['pinned'] = $pinnedN[$t['id']] ?? 0;
        }
        $taskCats[$t['category_id']] = true;
        if ($praktikant) {
            unset($t['shared'], $t['praktikant_shared']);   // praktikant nemá vědět, jak je viditelnost nastavená
        }
    }
    unset($t);

    $keep = [];
    $projectSolved = false;
    foreach ($cats as $c) {
        $c['id'] = (int) $c['id'];
        if ($project && $c['id'] !== $onlyCat) {
            continue;
        }
        if ($restricted && (int) $c['solved'] === 1) {
            $projectSolved = $projectSolved || $project;
            continue;
        }
        // Praktikant vidí kategorii, kterou správce zpřístupnil celou, a tu, ve které je aspoň jeden jeho úkol.
        if ($praktikant && $c['praktikant_mode'] !== 'all' && !isset($taskCats[$c['id']])) {
            continue;
        }
        $c['position']     = (float) $c['position'];
        $c['collapsed']    = !$restricted && (int) $c['collapsed'] === 1;
        $c['hidden']       = !$restricted && (int) $c['hidden'] === 1;
        $c['solved']       = (int) $c['solved'] === 1;
        $c['has_password'] = !$praktikant && $c['project_password'] !== '';
        if ($restricted) {
            unset($c['project_password'], $c['praktikant_mode'], $c['project_mode']);   // hesla ani nastavení viditelnosti nevidí praktikant ani projekt (vedoucí je vidí a mění, superadmin také)
        }
        $keep[] = $c;
    }
    $cats = $keep;

    // Lidé jen pro smazanou kategorii se nenabízejí nikde (vrátí se s obnovenou kategorií).
    $people = $pdo->query('SELECT id, name, discord_id, color, dm_enabled, offered, category_id, weekly FROM people
        WHERE category_id IS NULL OR category_id IN (SELECT id FROM categories WHERE deleted_at IS NULL) ORDER BY name COLLATE NOCASE')->fetchAll();
    $onTasks = [];
    if ($restricted) {
        foreach ($tasks as $t) {
            foreach (array_merge([$t['assignee_id']], $t['helpers']) as $pid) {
                if ($pid) {
                    $onTasks[(int) $pid] = true;
                }
            }
        }
    }
    $outPeople = [];
    foreach ($people as $p) {
        $p['id']          = (int) $p['id'];
        $p['category_id'] = $p['category_id'] === null ? null : (int) $p['category_id'];
        $p['dm_enabled']  = (int) $p['dm_enabled'] === 1;
        $p['offered']     = (int) $p['offered'] === 1;
        $p['weekly']      = (int) $p['weekly'] === 1;
        if ($praktikant) {
            if (!isset($onTasks[$p['id']])) {
                continue;   // kdo na viditelných úkolech není, se praktikantovi vůbec neposílá
            }
            $p = ['id' => $p['id'], 'name' => $p['name'], 'discord_id' => '', 'color' => $p['color'],
                'dm_enabled' => true, 'offered' => false, 'category_id' => null, 'weekly' => false];   // jen jméno a barva
        } elseif ($project) {
            $mine = $p['category_id'] === $onlyCat;
            if (!$mine && !isset($onTasks[$p['id']])) {
                continue;   // cizí lidi, kteří na viditelných úkolech nejsou, se vůbec neposílají
            }
            if (!$mine) {
                $p = ['id' => $p['id'], 'name' => $p['name'], 'discord_id' => '', 'color' => $p['color'],
                    'dm_enabled' => true, 'offered' => false, 'category_id' => $p['category_id'], 'weekly' => false];   // jen jméno a barva
            }
        }
        $outPeople[] = $p;
    }

    return [
        'role'        => $praktikant ? 'praktikant' : ($project ? 'project' : 'admin'),
        'project_solved' => $projectSolved,   // jen s heslem k projektu: jeho kategorie je označená jako vyřešená
        'categories'  => $cats,
        'tasks'       => $tasks,
        'people'      => $outPeople,
        'trash'       => $restricted ? null : [
            'categories' => (int) $pdo->query('SELECT COUNT(*) FROM categories WHERE deleted_at IS NOT NULL')->fetchColumn(),
            'tasks'      => (int) $pdo->query('SELECT COUNT(*) FROM tasks t WHERE t.deleted_at IS NOT NULL
                AND t.category_id IN (SELECT id FROM categories WHERE deleted_at IS NULL)')->fetchColumn(),
        ],
        'done_total'  => $restricted ? 0 : (int) meta_get('done_total', '0'),
        'discord'     => $restricted ? ['dm' => false, 'channel' => false] : [
            'dm'      => (string) cfg('discord_bot_token', '') !== '',
            'channel' => (string) cfg('discord_channel_webhook', '') !== '' || (string) cfg('discord_channel_id', '') !== '',
        ],
        // Heslo pro praktikanty vidí a nastavuje jen superadmin; vedoucí se jen dozví, jestli je role zapnutá.
        'praktikant_password' => ($restricted || $isLeader) ? null : praktikant_password(),
        'praktikant_on'       => $restricted ? false : praktikant_role_on(),
        'prefs'               => $account !== null ? prefs_get($account) : null,   // zapamatované zobrazení tohoto účtu
        'me'                  => $me,
        'events'              => ($restricted || !function_exists('events_list')) ? [] : events_list(),   // akce pro timeline (jen vedoucí a superadmin)
        'mentions'            => $hasPerson ? my_mentions((int) $me['person_id']) : null,   // moje zmínky pro úvodní stránku
        'title'       => (string) cfg('app_title', 'Úkolníček'),
        'today'       => (new DateTimeImmutable('today', tz()))->format('Y-m-d'),
    ];
}

/**
 * Koš: smazané kategorie (s úkoly) a samostatně smazané úkoly z živých kategorií.
 * Splněné úkoly jsou označené, protože se do statistik počítají dál.
 */
function fetch_trash(): array
{
    $pdo = db();
    $names = [];
    foreach ($pdo->query('SELECT id, name FROM people')->fetchAll() as $p) {
        $names[(int) $p['id']] = (string) $p['name'];
    }
    $helpers = [];
    foreach ($pdo->query('SELECT task_id, person_id FROM task_helpers')->fetchAll() as $h) {
        $helpers[(int) $h['task_id']][] = (int) $h['person_id'];
    }
    $mk = function (array $t) use ($names, $helpers): array {
        $id  = (int) $t['id'];
        $who = [];
        if ($t['assignee_id'] !== null && isset($names[(int) $t['assignee_id']])) {
            $who[] = $names[(int) $t['assignee_id']];
        }
        foreach ($helpers[$id] ?? [] as $pid) {
            if (isset($names[$pid])) {
                $who[] = $names[$pid];
            }
        }
        return [
            'id' => $id, 'category_id' => (int) $t['category_id'], 'title' => (string) $t['title'],
            'completed_at' => $t['completed_at'], 'created_at' => $t['created_at'], 'deleted_at' => $t['deleted_at'],
            'by_cat' => (int) $t['deleted_by_cat'] === 1, 'who' => $who,
        ];
    };
    $tasksByCat = [];
    $loose      = [];
    $rows = $pdo->query(
        'SELECT t.id, t.category_id, t.title, t.completed_at, t.created_at, t.deleted_at, t.deleted_by_cat, t.assignee_id, c.deleted_at AS cat_deleted
         FROM tasks t LEFT JOIN categories c ON c.id = t.category_id
         WHERE t.deleted_at IS NOT NULL ORDER BY t.deleted_at DESC, t.id DESC'
    )->fetchAll();
    foreach ($rows as $t) {
        if ($t['cat_deleted'] !== null) {
            $tasksByCat[(int) $t['category_id']][] = $mk($t);
        } else {
            $loose[] = $mk($t);
        }
    }
    $cats = [];
    foreach ($pdo->query('SELECT id, name, color, deleted_at FROM categories WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC, id DESC')->fetchAll() as $c) {
        $cats[] = ['id' => (int) $c['id'], 'name' => (string) $c['name'], 'color' => (string) $c['color'],
            'deleted_at' => $c['deleted_at'], 'tasks' => $tasksByCat[(int) $c['id']] ?? []];
    }
    $live = [];
    $open = [];   // do vyřešené kategorie se obnovovat nenabízí
    foreach ($pdo->query('SELECT id, name, solved FROM categories WHERE deleted_at IS NULL ORDER BY position, id')->fetchAll() as $c) {
        $live[(int) $c['id']] = (string) $c['name'];
        if ((int) $c['solved'] !== 1) {
            $open[(int) $c['id']] = (string) $c['name'];
        }
    }
    foreach ($loose as &$l) {
        $l['category_name'] = $live[$l['category_id']] ?? '';
    }
    unset($l);
    return ['categories' => $cats, 'tasks' => $loose, 'live_categories' => array_map(fn($id, $n) => ['id' => $id, 'name' => $n], array_keys($open), $open)];
}

function get_task(int $id, bool $withDeleted = false): ?array
{
    $st = db()->prepare('SELECT * FROM tasks WHERE id = ?' . ($withDeleted ? '' : ' AND deleted_at IS NULL'));
    $st->execute([$id]);
    $t = $st->fetch();
    if (!$t) {
        return null;
    }
    $t['id']          = (int) $t['id'];
    $t['category_id'] = (int) $t['category_id'];
    $t['assignee_id'] = $t['assignee_id'] === null ? null : (int) $t['assignee_id'];

    $h = db()->prepare('SELECT person_id FROM task_helpers WHERE task_id = ? ORDER BY person_id');
    $h->execute([$id]);
    $t['helpers'] = array_map('intval', $h->fetchAll(PDO::FETCH_COLUMN));
    $t['links']   = get_links($id);
    return $t;
}

function get_person(?int $id): ?array
{
    if (!$id) {
        return null;
    }
    $st = db()->prepare('SELECT * FROM people WHERE id = ?');
    $st->execute([$id]);
    $p = $st->fetch();
    if (!$p) {
        return null;
    }
    $p['id'] = (int) $p['id'];
    return $p;
}

function get_category(int $id, bool $withDeleted = false): ?array
{
    $st = db()->prepare('SELECT * FROM categories WHERE id = ?' . ($withDeleted ? '' : ' AND deleted_at IS NULL'));
    $st->execute([$id]);
    $c = $st->fetch();
    return $c ?: null;
}

function not_offered_msg(array $p): string
{
    return '„' . $p['name'] . '“ se teď nenabízí (v „Lidé a Discord“ je vypnuté „nabízet?“), takže ho nejde přidat k úkolu.';
}

/**
 * Zkontroluje, jestli se smí lidé z $ids nově přidat k úkolu v kategorii $catId. Kdo už na úkolu je ($already),
 * tam smí zůstat, i když se zrovna nenabízí. Pravidla:
 *  – člověk jen pro jinou kategorii se nepřidá,
 *  – kdo se zrovna nenabízí („nabízet?“ vypnuté), se nepřidá,
 *  – s heslem k projektu ($project) jde přidat jen lidi téhle kategorie, ne ty vedené pro celý systém.
 * Vrací text chyby, nebo null, když je všechno v pořádku.
 */
function assign_error(array $ids, array $already, int $catId, bool $project = false): ?string
{
    foreach ($ids as $id) {
        $id = (int) $id;
        if ($id <= 0 || in_array($id, $already, true)) {
            continue;
        }
        $p = get_person($id);
        if (!$p) {
            continue;
        }
        $pc = $p['category_id'] === null ? null : (int) $p['category_id'];
        if ($pc !== null && $pc !== $catId) {
            return '„' . $p['name'] . '“ patří jen do jiné kategorie, k tomuhle úkolu ho přidat nejde.';
        }
        if ($project && $pc === null) {
            return 'Tuhle osobu smí k úkolu přidat jen správce. Můžeš ale přidat nového člověka přímo do téhle kategorie.';
        }
        if ((int) $p['offered'] !== 1) {
            return not_offered_msg($p);
        }
    }
    return null;
}

/** Kolik lidí je zadaných jen pro kategorii $catId. */
function local_people_count(int $catId): int
{
    $st = db()->prepare('SELECT COUNT(*) FROM people WHERE category_id = ?');
    $st->execute([$catId]);
    return (int) $st->fetchColumn();
}

/** Je v kategorii $catId (mezi lidmi zadanými jen pro ni) už člověk se stejným jménem? Velikost písmen nehraje roli. */
function local_name_taken(int $catId, string $name, int $exceptId = 0): bool
{
    $st = db()->prepare('SELECT id, name FROM people WHERE category_id = ?');
    $st->execute([$catId]);
    foreach ($st->fetchAll() as $r) {
        if ((int) $r['id'] !== $exceptId && mb_strtolower(trim((string) $r['name'])) === mb_strtolower(trim($name))) {
            return true;
        }
    }
    return false;
}

/** Úkol, který smí vidět a upravovat přihlášený heslem k projektu: z jeho kategorie a označený jako viditelný (nebo je celá kategorie zpřístupněná). */
function project_can_see(?array $task, int $projectCat): bool
{
    if ($task === null || (int) $task['category_id'] !== $projectCat) {
        return false;
    }
    $c = get_category($projectCat);
    if ($c === null || (int) ($c['solved'] ?? 0) === 1) {
        return false;
    }
    return (string) ($c['project_mode'] ?? 'marked') === 'all' || (int) ($task['shared'] ?? 0) === 1;
}

/** Heslo role Praktikant ('' = role je vypnutá). Je jedno pro celý úkolník, nastavuje ho správce. */
function praktikant_password(): string
{
    return meta_get('praktikant_password', '');
}

/**
 * Úkol, který smí vidět a upravovat praktikant: z živé kategorie, kterou správce zpřístupnil celou,
 * nebo z kategorie s režimem „jen vybrané úkoly“ a s označením u úkolu.
 */
function praktikant_can_see(?array $task): bool
{
    if ($task === null) {
        return false;
    }
    $c = get_category((int) $task['category_id']);
    if (!$c || (int) ($c['solved'] ?? 0) === 1) {
        return false;   // vyřešená kategorie se praktikantům nezobrazuje
    }
    return (string) ($c['praktikant_mode'] ?? 'tasks') === 'all' || (int) ($task['praktikant_shared'] ?? 0) === 1;
}

/**
 * Zkontroluje nové heslo pro praktikanty. Prázdné = vypnutí role. Nesmí se shodovat s hlavním heslem
 * ani s heslem k projektu žádné kategorie (z jednoho pole by pak nešlo poznat, co se tím myslí).
 */
function praktikant_password_error(string $pw, callable $isAdminPassword): ?string
{
    if ($pw === '') {
        return null;
    }
    if (mb_strlen($pw) < PROJECT_PASSWORD_MIN) {
        return 'Heslo pro praktikanty má mít aspoň ' . PROJECT_PASSWORD_MIN . ' znaky.';
    }
    if (mb_strlen($pw) > PROJECT_PASSWORD_MAX) {
        return 'Heslo pro praktikanty může mít nejvýše ' . PROJECT_PASSWORD_MAX . ' znaků.';
    }
    if (preg_match('/[\x00-\x1f\x7f]/', $pw)) {
        return 'Heslo pro praktikanty nesmí obsahovat řídicí znaky.';
    }
    if ($isAdminPassword($pw)) {
        return 'Heslo pro praktikanty se nesmí shodovat s hlavním heslem.';
    }
    foreach (db()->query("SELECT name, password_hash FROM prak_accounts WHERE password_hash <> ''")->fetchAll() as $a) {
        if (password_verify($pw, (string) $a['password_hash'])) {
            return 'Stejné heslo už má osobní účet praktikanta „' . $a['name'] . '“. Společné heslo musí být jiné.';
        }
    }
    $st = db()->prepare("SELECT name FROM categories WHERE project_password = ? LIMIT 1");
    $st->execute([$pw]);
    if (($other = $st->fetchColumn()) !== false) {
        return 'Stejné heslo už je heslem k projektu kategorie „' . $other . '“. Heslo pro praktikanty musí být jiné.';
    }
    return null;
}

/**
 * Nastaví (nebo při '' zruší) heslo pro praktikanty. Po zrušení se všechno, co bylo praktikantům zpřístupněné,
 * vrátí do výchozího stavu, aby se to neodkrylo nikomu, kdo heslo dostane později.
 */
function set_praktikant_password(string $pw): void
{
    $pdo = db();
    $pdo->beginTransaction();
    meta_set('praktikant_password', $pw);
    $pdo->commit();
    praktikant_reset_if_off();
}

/** Role Praktikant je zapnutá, pokud je nastavené společné heslo, nebo existuje aspoň jeden osobní účet s heslem. */
function praktikant_role_on(): bool
{
    if (praktikant_password() !== '') {
        return true;
    }
    return (int) db()->query("SELECT COUNT(*) FROM prak_accounts WHERE password_hash <> ''")->fetchColumn() > 0;
}

/** Když role Praktikant úplně zanikla, všechno, co bylo praktikantům zpřístupněné, se vrátí do výchozího stavu. */
function praktikant_reset_if_off(): void
{
    if (praktikant_role_on()) {
        return;
    }
    $pdo = db();
    $pdo->beginTransaction();
    $pdo->exec('UPDATE tasks SET praktikant_shared = 0');
    $pdo->exec("UPDATE categories SET praktikant_mode = 'tasks'");
    $pdo->commit();
}

/* ---- Osobní účty praktikantů ---- */

const PRAK_PASSWORD_MIN = 6;
const PRAK_NAME_MAX = 60;

function get_prak_account(int $id): ?array
{
    $st = db()->prepare('SELECT * FROM prak_accounts WHERE id = ?');
    $st->execute([$id]);
    $a = $st->fetch();
    if (!$a) {
        return null;
    }
    $a['id'] = (int) $a['id'];
    return $a;
}

function prak_accounts_list(): array
{
    $out = [];
    foreach (db()->query('SELECT * FROM prak_accounts ORDER BY name COLLATE NOCASE')->fetchAll() as $a) {
        $out[] = [
            'id'            => (int) $a['id'],
            'name'          => $a['name'],
            'has_password'  => $a['password_hash'] !== '',
            'last_login_at' => $a['last_login_at'],
        ];
    }
    return $out;
}

/** Účet praktikanta, jehož osobní heslo je $given (nebo null). Projde všechny, ať doba odpovědi neprozradí, kolikátý sedí. */
function prak_account_for_password(string $given): ?array
{
    if ($given === '') {
        return null;
    }
    $found = null;
    foreach (db()->query("SELECT * FROM prak_accounts WHERE password_hash <> ''")->fetchAll() as $a) {
        if (password_verify($given, (string) $a['password_hash']) && $found === null) {
            $a['id'] = (int) $a['id'];
            $found = $a;
        }
    }
    return $found;
}

/** Nové osobní heslo praktikanta: jedinečné mezi účty, jiné než hlavní a než společné heslo pro praktikanty. '' = zrušení. */
function prak_password_error(string $pw, int $exceptId, callable $isAdminPassword): ?string
{
    if ($pw === '') {
        return null;
    }
    if (mb_strlen($pw) < PRAK_PASSWORD_MIN) {
        return 'Heslo praktikanta má mít aspoň ' . PRAK_PASSWORD_MIN . ' znaků.';
    }
    if (mb_strlen($pw) > PROJECT_PASSWORD_MAX) {
        return 'Heslo praktikanta může mít nejvýše ' . PROJECT_PASSWORD_MAX . ' znaků.';
    }
    if (preg_match('/[\x00-\x1f\x7f]/', $pw)) {
        return 'Heslo nesmí obsahovat řídicí znaky.';
    }
    if ($isAdminPassword($pw)) {
        return 'Heslo se nesmí shodovat s hlavním heslem.';
    }
    if (praktikant_password() !== '' && hash_equals(praktikant_password(), $pw)) {
        return 'Heslo se nesmí shodovat se společným heslem pro praktikanty.';
    }
    foreach (db()->query("SELECT id, password_hash FROM prak_accounts WHERE password_hash <> ''")->fetchAll() as $a) {
        if ((int) $a['id'] !== $exceptId && password_verify($pw, (string) $a['password_hash'])) {
            return 'Stejné heslo už má jiný praktikant. Každý musí mít své (zkus „Vymyslet“).';
        }
    }
    return null;
}

function prak_set_password(int $id, string $pw): void
{
    db()->prepare('UPDATE prak_accounts SET password_hash = ?, pw_ver = ? WHERE id = ?')
        ->execute([$pw === '' ? '' : password_hash($pw, PASSWORD_DEFAULT), bin2hex(random_bytes(8)), $id]);
}

/* ---- Zapamatované zobrazení pro každý účet ---- */

/** Upraví zobrazení, které poslal prohlížeč, na bezpečný tvar (jen známé klíče a typy). */
function clean_prefs($in): array
{
    $in  = is_array($in) ? $in : [];
    $out = [];
    $out['view']       = (($in['view'] ?? '') === 'board') ? 'board' : 'list';
    $pf = (string) ($in['person'] ?? 'all');
    $out['person']     = preg_match('/^(all|none|\d{1,9})$/', $pf) ? $pf : 'all';
    $ef = (string) ($in['event'] ?? 'all');   // filtr podle akce: all / none (úkoly bez akce) / číslo akce
    $out['event']      = preg_match('/^(all|none|\d{1,9})$/', $ef) ? $ef : 'all';
    foreach (['hideDone', 'showHidden', 'showSolved', 'menFold', 'onlyDoing', 'onlyRed', 'myFold'] as $k) {
        $out[$k] = !empty($in[$k]);
    }
    if (array_key_exists('muted', $in)) {
        $out['muted'] = !empty($in['muted']);   // vypnutý zvuk zůstává, dokud ho člověk sám nezapne
    }
    foreach (['collapsed', 'hidden'] as $k) {
        $m = [];
        if (isset($in[$k]) && is_array($in[$k])) {
            foreach ($in[$k] as $id => $v) {
                if (preg_match('/^\d{1,9}$/', (string) $id) && count($m) < 500) {
                    $m[(string) (int) $id] = (bool) $v;
                }
            }
        }
        $out[$k] = (object) $m;
    }
    return $out;
}

function prefs_get(string $account): ?array
{
    $st = db()->prepare('SELECT data FROM user_prefs WHERE account = ?');
    $st->execute([$account]);
    $j = $st->fetchColumn();
    if ($j === false) {
        return null;
    }
    $d = json_decode((string) $j, true);
    return is_array($d) ? $d : null;
}

function prefs_set(string $account, array $prefs): void
{
    if (!array_key_exists('muted', $prefs)) {   // starší stránka ztlumení neposílá: nesmí ho smazat
        $old = prefs_get($account);
        if ($old && array_key_exists('muted', $old)) {
            $prefs['muted'] = (bool) $old['muted'];
        }
    }
    db()->prepare('INSERT OR REPLACE INTO user_prefs (account, data, updated_at) VALUES (?, ?, ?)')
        ->execute([$account, json_encode($prefs, JSON_UNESCAPED_UNICODE), now_iso()]);
}

const PROJECT_PASSWORD_MIN = 4;
const PROJECT_PASSWORD_MAX = 60;
const PROJECT_PEOPLE_MAX   = 60;

/**
 * Zkontroluje nové heslo k projektu kategorie $catId (0 = kategorie ještě není). Prázdné heslo = zrušení.
 * Vrací text chyby, nebo null.
 */
function project_password_error(int $catId, string $pw, callable $isAdminPassword): ?string
{
    if ($pw === '') {
        return null;
    }
    if (mb_strlen($pw) < PROJECT_PASSWORD_MIN) {
        return 'Heslo k projektu má mít aspoň ' . PROJECT_PASSWORD_MIN . ' znaky.';
    }
    if (mb_strlen($pw) > PROJECT_PASSWORD_MAX) {
        return 'Heslo k projektu může mít nejvýše ' . PROJECT_PASSWORD_MAX . ' znaků.';
    }
    if (preg_match('/[\x00-\x1f\x7f]/', $pw)) {
        return 'Heslo k projektu nesmí obsahovat řídicí znaky.';
    }
    if ($isAdminPassword($pw)) {
        return 'Heslo k projektu se nesmí shodovat s hlavním heslem.';
    }
    if (praktikant_password() !== '' && hash_equals(praktikant_password(), $pw)) {
        return 'Heslo k projektu se nesmí shodovat s heslem pro praktikanty.';
    }
    $st = db()->prepare("SELECT name FROM categories WHERE project_password = ? AND id <> ? LIMIT 1");
    $st->execute([$pw, $catId]);
    if (($other = $st->fetchColumn()) !== false) {
        return 'Stejné heslo už má kategorie „' . $other . '“. Každá kategorie musí mít své.';
    }
    return null;
}

/** Kategorie, jejíž heslo k projektu je $given (nebo null). */
function category_for_project_password(string $given): ?array
{
    if ($given === '') {
        return null;
    }
    $found = null;
    foreach (db()->query("SELECT * FROM categories WHERE project_password <> '' AND deleted_at IS NULL")->fetchAll() as $c) {
        if (hash_equals((string) $c['project_password'], $given)) {
            $found = $c;   // projde všechny, ať doba odpovědi neprozradí, kolikátá kategorie sedí
        }
    }
    return $found;
}

/**
 * Odtajnění úkolů po zrušení hesla: nic, co kdy bylo označené, nesmí „přežít“ a odkrýt se novému heslu.
 * $what: 'project' = jen označení pro heslo k projektu, 'praktikant' = jen pro praktikanty (a režim kategorie), 'all' = obojí.
 */
function unshare_category_tasks(int $catId, string $what = 'all'): void
{
    $pdo = db();
    if ($what === 'project' || $what === 'all') {
        $pdo->prepare('UPDATE tasks SET shared = 0 WHERE category_id = ?')->execute([$catId]);
        $pdo->prepare("UPDATE categories SET project_mode = 'marked' WHERE id = ?")->execute([$catId]);   // nové heslo nesmí zdědit „celou kategorii“
    }
    if ($what === 'praktikant' || $what === 'all') {
        $pdo->prepare('UPDATE tasks SET praktikant_shared = 0 WHERE category_id = ?')->execute([$catId]);
        $pdo->prepare("UPDATE categories SET praktikant_mode = 'tasks' WHERE id = ?")->execute([$catId]);
    }
}

/**
 * Po smazání kategorie: lidé jen pro ni, kteří jsou ještě na nějakém (nesmazaném) úkolu, se stanou lidmi
 * pro celý systém s vypnutým „nabízet?“ (zůstanou u svých úkolů, nikde se nenabízejí). Ostatní zůstávají
 * u smazané kategorie, aby se s ní vrátili. $final = kategorie se maže navždy: kdo není přiřazený nikde, smaže se,
 * kdo je (i na smazaném úkolu jinde), zůstane jako člověk bez nabízení.
 * Volat uvnitř transakce, až když jsou úkoly kategorie přesunuté nebo smazané.
 */
function retire_local_people(int $catId, bool $final = false): void
{
    $pdo = db();
    $st  = $pdo->prepare('SELECT id FROM people WHERE category_id = ?');
    $st->execute([$catId]);
    $live = $final ? '' : ' AND deleted_at IS NULL';
    foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $pid) {
        $pid  = (int) $pid;
        $used = $pdo->prepare('SELECT 1 FROM tasks WHERE (assignee_id = ? OR id IN (SELECT task_id FROM task_helpers WHERE person_id = ?))' . $live . ' LIMIT 1');
        $used->execute([$pid, $pid]);
        if ($used->fetchColumn()) {
            $pdo->prepare('UPDATE people SET category_id = NULL, offered = 0 WHERE id = ?')->execute([$pid]);
        } elseif ($final) {
            $pdo->prepare('DELETE FROM comment_mentions WHERE person_id = ?')->execute([$pid]);
            $pdo->prepare('DELETE FROM people WHERE id = ?')->execute([$pid]);
        }
    }
}

/* ---- Vedoucí (každý s vlastním heslem) a superadmin ---- */

const LEADER_PASSWORD_MIN = 8;
const LEADER_PASSWORD_MAX = 60;
const LEADER_GREETING_MAX = 300;

/** Pozdravy, když superadmin vedoucímu žádný vlastní nenapsal. {jmeno} se nahradí jeho jménem. */
const LEADER_DEFAULT_GREETINGS = [
    'Zdar a zase zdar, {jmeno}! Smrtolajny na tebe už netrpělivě čekají.',
    'Vítej zpět, {jmeno}. Resty se samy nesplní – bohužel.',
    'Nazdar, {jmeno}! Dnes je dobrý den něco napáchat.',
    '{jmeno}, táborák hoří a úkolník na tebe čeká. Pojď na to!',
    'Ahoj {jmeno}! Kdo se nebojí smrtolajny, ten se nebojí ničeho.',
];

function leader_row_sql(): string
{
    return 'SELECT l.id, l.person_id, l.password_hash, l.pw_ver, l.greeting, l.created_at, l.last_login_at, l.reset_hash, l.reset_expires, l.reset_sent_at, p.name, p.color, p.discord_id
        FROM leaders l JOIN people p ON p.id = l.person_id';
}

function get_leader(int $id): ?array
{
    $st = db()->prepare(leader_row_sql() . ' WHERE l.id = ?');
    $st->execute([$id]);
    $l = $st->fetch();
    if (!$l) {
        return null;
    }
    $l['id'] = (int) $l['id'];
    $l['person_id'] = (int) $l['person_id'];
    return $l;
}

function leader_for_person(int $personId): ?array
{
    $st = db()->prepare(leader_row_sql() . ' WHERE l.person_id = ?');
    $st->execute([$personId]);
    $l = $st->fetch();
    if (!$l) {
        return null;
    }
    $l['id'] = (int) $l['id'];
    $l['person_id'] = (int) $l['person_id'];
    return $l;
}

/** Seznam vedoucích pro superadmina (hesla ani jejich hashe se neposílají). */
function leaders_list(): array
{
    $out = [];
    foreach (db()->query(leader_row_sql() . ' ORDER BY p.name COLLATE NOCASE')->fetchAll() as $l) {
        $out[] = [
            'id'            => (int) $l['id'],
            'person_id'     => (int) $l['person_id'],
            'name'          => $l['name'],
            'color'         => $l['color'],
            'has_password'  => $l['password_hash'] !== '',
            'greeting'      => $l['greeting'],
            'last_login_at' => $l['last_login_at'],
        ];
    }
    return $out;
}

/**
 * Vedoucí, jehož osobní heslo je $given (nebo null). Projde všechny, ať doba odpovědi neprozradí, kolikátý sedí.
 * Platí i jednorázové heslo z obnovy (do hodiny od poslání): takové přihlášení má 'via_reset' = true
 * a vedoucí si pak musí zvolit nové heslo.
 */
function leader_for_password(string $given): ?array
{
    if ($given === '') {
        return null;
    }
    $found = null;
    foreach (db()->query(leader_row_sql() . " WHERE l.password_hash <> '' OR l.reset_hash <> ''")->fetchAll() as $l) {
        $byMain  = (string) $l['password_hash'] !== '' && password_verify($given, (string) $l['password_hash']);
        $byReset = !$byMain && (string) $l['reset_hash'] !== '' && (int) $l['reset_expires'] >= time()
            && password_verify($given, (string) $l['reset_hash']);
        if (($byMain || $byReset) && $found === null) {
            $l['id'] = (int) $l['id'];
            $l['person_id'] = (int) $l['person_id'];
            $l['via_reset'] = $byReset;
            $found = $l;
        }
    }
    return $found;
}

/**
 * Zkontroluje nové osobní heslo vedoucího. Musí být jedinečné mezi vedoucími (podle hesla se pozná, kdo se přihlašuje)
 * a jiné než hlavní heslo. Prázdné = zrušení hesla (vedoucí se pak nemůže přihlásit).
 */
function leader_password_error(string $pw, int $exceptId, callable $isAdminPassword, bool $quiet = false): ?string
{
    if ($pw === '') {
        return null;
    }
    if (mb_strlen($pw) < LEADER_PASSWORD_MIN) {
        return 'Osobní heslo vedoucího má mít aspoň ' . LEADER_PASSWORD_MIN . ' znaků.';
    }
    if (mb_strlen($pw) > LEADER_PASSWORD_MAX) {
        return 'Osobní heslo vedoucího může mít nejvýše ' . LEADER_PASSWORD_MAX . ' znaků.';
    }
    if (preg_match('/[\x00-\x1f\x7f]/', $pw)) {
        return 'Heslo nesmí obsahovat řídicí znaky.';
    }
    if ($isAdminPassword($pw)) {
        return 'Osobní heslo se nesmí shodovat s hlavním heslem.';
    }
    foreach (db()->query("SELECT l.id, l.password_hash, p.name FROM leaders l JOIN people p ON p.id = l.person_id WHERE l.password_hash <> ''")->fetchAll() as $l) {
        if ((int) $l['id'] !== $exceptId && password_verify($pw, (string) $l['password_hash'])) {
            if ($quiet) {   // vedoucí si volí heslo sám: nesmí se dozvědět, že ho má někdo jiný
                login_failed();
                return 'Tohle heslo nejde použít, zvol si jiné.';
            }
            return 'Stejné heslo už má jiný vedoucí. Každý musí mít své (zkus „Vymyslet“).';
        }
    }
    return null;
}

/** Nastaví osobní heslo ('' = zrušit). Změna i zrušení hned odhlásí všechna přihlášení tohoto vedoucího. */
function leader_set_password(int $id, string $pw): void
{
    db()->prepare("UPDATE leaders SET password_hash = ?, pw_ver = ?, reset_hash = '', reset_expires = 0 WHERE id = ?")
        ->execute([$pw === '' ? '' : password_hash($pw, PASSWORD_DEFAULT), bin2hex(random_bytes(8)), $id]);
}

/** Text pozdravu po přihlášení vedoucího (vlastní, nebo některý z obecných). */
function leader_greeting_text(array $leader): string
{
    $g = trim((string) ($leader['greeting'] ?? ''));
    if ($g === '') {
        $g = LEADER_DEFAULT_GREETINGS[random_int(0, count(LEADER_DEFAULT_GREETINGS) - 1)];
    }
    return str_replace(['{jmeno}', '{jméno}'], (string) $leader['name'], $g);
}

/* ---- Superadmin: heslo z nastavení, Discord ID, obnova hesla ---- */

const SUPER_PASSWORD_MIN = 8;
const RESET_CODE_TTL     = 3600;   // jednorázové heslo z obnovy platí hodinu
const RESET_MIN_GAP      = 120;    // nové jednorázové heslo nejdřív za dvě minuty (ať se nikomu neposílají desítky zpráv)

/** Heslo superadmina nastavené v aplikaci ('' = platí heslo z config.php). Má před config.php přednost. */
function super_password_hash(): string
{
    return meta_get('super_password_hash', '');
}

/**
 * Záchranná brzda: kdo má přístup k souborům na serveru, vytvoří prázdný soubor data/RESET-SUPERADMIN.txt.
 * Při dalším přihlášení se heslo nastavené v aplikaci zruší a zase platí heslo z config.php.
 */
function super_recovery_check(): void
{
    $f = __DIR__ . '/data/RESET-SUPERADMIN.txt';
    if (is_file($f)) {
        meta_set('super_password_hash', '');
        meta_set('super_reset_hash', '');
        meta_set('super_pw_ver', bin2hex(random_bytes(8)));
        @unlink($f);
    }
}

/** Verze hesla superadmina: když se změní, ostatní přihlášení superadmina přestanou platit. */
function super_pw_ver(): string
{
    return meta_get('super_pw_ver', '');
}

/** Jednorázové heslo z obnovy superadmina platí a je mu ještě čas? */
function super_reset_valid(string $given): bool
{
    $h = meta_get('super_reset_hash', '');
    return $h !== '' && (int) meta_get('super_reset_expires', '0') >= time() && password_verify($given, $h);
}

function super_discord_id(): string
{
    return meta_get('super_discord_id', '');
}

/** Člověk ze seznamu, za kterého se superadmin vydává kvůli zmínkám (0 = žádný). */
function super_person_id(): int
{
    $id = (int) meta_get('super_person_id', '0');
    return $id > 0 && get_person($id) ? $id : 0;
}

/** Nové heslo superadmina: nesmí se shodovat s žádným jiným heslem v úkolníčku (každé pole na přihlašovací obrazovce je samostatné). */
function super_password_error(string $pw): ?string
{
    if (mb_strlen($pw) < SUPER_PASSWORD_MIN) {
        return 'Hlavní heslo má mít aspoň ' . SUPER_PASSWORD_MIN . ' znaků.';
    }
    if (mb_strlen($pw) > LEADER_PASSWORD_MAX) {
        return 'Hlavní heslo může mít nejvýše ' . LEADER_PASSWORD_MAX . ' znaků.';
    }
    if (preg_match('/[\x00-\x1f\x7f]/', $pw)) {
        return 'Heslo nesmí obsahovat řídicí znaky.';
    }
    $generic = 'Tohle heslo nejde použít, zvol si jiné.';
    $prak = praktikant_password();
    if ($prak !== '' && hash_equals($prak, $pw)) {
        return $generic;
    }
    foreach (db()->query("SELECT project_password FROM categories WHERE project_password <> ''")->fetchAll() as $c) {
        if (hash_equals((string) $c['project_password'], $pw)) {
            return $generic;
        }
    }
    foreach (db()->query("SELECT password_hash FROM leaders WHERE password_hash <> ''")->fetchAll() as $l) {
        if (password_verify($pw, (string) $l['password_hash'])) {
            return $generic;
        }
    }
    foreach (db()->query("SELECT password_hash FROM prak_accounts WHERE password_hash <> ''")->fetchAll() as $a) {
        if (password_verify($pw, (string) $a['password_hash'])) {
            return $generic;
        }
    }
    return null;
}

/** Uloží nové heslo superadmina (přepíše config.php) a odhlásí všechna ostatní jeho přihlášení. */
function super_set_password(string $pw): string
{
    $ver = bin2hex(random_bytes(8));
    meta_set('super_password_hash', password_hash($pw, PASSWORD_DEFAULT));
    meta_set('super_reset_hash', '');
    meta_set('super_reset_expires', '0');
    meta_set('super_pw_ver', $ver);
    return $ver;
}

/** Náhodné jednorázové heslo (bez zaměnitelných znaků), např. kmrt-4xwp-9hbn. */
function reset_code(): string
{
    $alpha = 'abcdefghjkmnpqrstuvwxyz23456789';
    $out   = '';
    for ($i = 0; $i < 12; $i++) {
        $out .= $alpha[random_int(0, strlen($alpha) - 1)];
        if ($i % 4 === 3 && $i < 11) {
            $out .= '-';
        }
    }
    return $out;
}

/** Vedoucí podle jména (bez ohledu na velikost písmen a mezery okolo); jména se porovnávají jen mezi vedoucími. */
/**
 * Jméno pro porovnávání: malá písmena, bez diakritiky, jedna mezera mezi slovy („Mája“ = „maja“ = „MÁJA“).
 * Funguje i bez rozšíření intl (české, slovenské, polské a německé znaky má vlastní tabulku).
 */
function fold_name(string $s): string
{
    $s = mb_strtolower(trim((string) preg_replace('/\s+/u', ' ', $s)), 'UTF-8');
    if (class_exists('Normalizer')) {
        $d = Normalizer::normalize($s, Normalizer::FORM_D);
        if (is_string($d)) {
            $s = (string) preg_replace('/\p{Mn}+/u', '', $d);
        }
    }
    static $map = null;
    if ($map === null) {
        $map = [];
        foreach (['a' => 'áàâäãåāăą', 'c' => 'čćç', 'd' => 'ďđ', 'e' => 'éèêëěēę', 'i' => 'íìîïī', 'l' => 'ľĺł', 'n' => 'ňńñ',
                  'o' => 'óòôöõøőō', 'r' => 'řŕ', 's' => 'šśş', 't' => 'ťţ', 'u' => 'úùûüůűū', 'y' => 'ýÿ', 'z' => 'žźż'] as $plain => $chars) {
            foreach (preg_split('//u', $chars, -1, PREG_SPLIT_NO_EMPTY) as $ch) {
                $map[$ch] = $plain;
            }
        }
        $map['ß'] = 'ss';
        $map['æ'] = 'ae';
        $map['œ'] = 'oe';
    }
    return strtr($s, $map);
}

/**
 * Vedoucí podle jména, bez ohledu na velikost písmen a diakritiku (Mája = maja = MAJA).
 * Přesná shoda (jen velikost písmen) má přednost; když by se jménu bez diakritiky hodili dva různí vedoucí a přesná shoda není, vrací null.
 */
function leader_by_name(string $name): ?array
{
    $exact = mb_strtolower(trim((string) preg_replace('/\s+/u', ' ', $name)), 'UTF-8');
    $fold  = fold_name($name);
    if ($fold === '') {
        return null;
    }
    $hits = [];
    foreach (db()->query(leader_row_sql())->fetchAll() as $l) {
        $l['id'] = (int) $l['id'];
        $l['person_id'] = (int) $l['person_id'];
        if (mb_strtolower(trim((string) preg_replace('/\s+/u', ' ', (string) $l['name'])), 'UTF-8') === $exact) {
            return $l;
        }
        if (fold_name((string) $l['name']) === $fold) {
            $hits[] = $l;
        }
    }
    return count($hits) === 1 ? $hits[0] : null;
}

/**
 * Žádost o zapomenuté heslo. Vždy proběhne stejně pro hledače i pro neexistující účet (odpověď nic neprozradí).
 * $who = jméno vedoucího, nebo „superadmin“. Když účet existuje, má Discord ID a není v odstupu mezi zprávami,
 * vznikne nové jednorázové heslo (staré heslo zůstává platné) a pošle se do soukromé zprávy.
 * Vrací true, když se zpráva skutečně zařadila (jen pro testy a log, klientovi se to neříká).
 */
function password_reset_request(string $who): bool
{
    $who   = trim($who);
    $code  = reset_code();
    $hash  = password_hash($code, PASSWORD_DEFAULT);   // vždy, ať doba odpovědi neprozradí, jestli účet existuje
    $isSup = in_array(fold_name($who), ['superadmin', 'super admin', 'hlavni', 'admin'], true);
    $now   = time();
    if ($isSup) {
        $did = super_discord_id();
        if ($did === '' || $now - (int) meta_get('super_reset_sent_at', '0') < RESET_MIN_GAP) {
            return false;
        }
        meta_set('super_reset_hash', $hash);
        meta_set('super_reset_expires', (string) ($now + RESET_CODE_TTL));
        meta_set('super_reset_sent_at', (string) $now);
        notify_password_reset($did, 'superadmin', $code);
        return true;
    }
    $l = leader_by_name($who);
    if (!$l || (string) $l['discord_id'] === '' || (string) $l['password_hash'] === '' || $now - (int) $l['reset_sent_at'] < RESET_MIN_GAP) {   // bez hesla = účet zrušen, obnova ho neoživí
        return false;
    }
    db()->prepare('UPDATE leaders SET reset_hash = ?, reset_expires = ?, reset_sent_at = ? WHERE id = ?')
        ->execute([$hash, $now + RESET_CODE_TTL, $now, (int) $l['id']]);
    notify_password_reset((string) $l['discord_id'], (string) $l['name'], $code);
    return true;
}

/* ---- Zmínky: přečtené / nepřečtené, připnuté k vyřešení ---- */

/** Moje zmínky pro úvodní stránku: nepřečtené a připnuté (nejdřív připnuté, pak nejnovější). Jen u živých úkolů. */
function my_mentions(int $personId, int $limit = 60): array
{
    $st = db()->prepare('SELECT m.comment_id, m.read_at, m.pinned_at, c.task_id, c.author_name, c.body, c.created_at, t.title, t.category_id, t.completed_at
        FROM comment_mentions m
        JOIN comments c ON c.id = m.comment_id
        JOIN tasks t ON t.id = c.task_id
        WHERE m.person_id = ? AND t.deleted_at IS NULL AND (m.read_at IS NULL OR m.pinned_at IS NOT NULL)
        ORDER BY (m.pinned_at IS NULL), c.id DESC LIMIT ' . (int) $limit);
    $st->execute([$personId]);
    $out = [];
    foreach ($st->fetchAll() as $r) {
        $text = comment_plain_text((string) $r['body']);
        if (mb_strlen($text) > 280) {
            $text = rtrim(mb_substr($text, 0, 279)) . '…';
        }
        $out[] = [
            'comment_id'  => (int) $r['comment_id'],
            'task_id'     => (int) $r['task_id'],
            'task_title'  => $r['title'],
            'task_done'   => $r['completed_at'] !== null,
            'category_id' => (int) $r['category_id'],
            'author'      => $r['author_name'],
            'text'        => $text,
            'created_at'  => $r['created_at'],
            'read'        => $r['read_at'] !== null,
            'pinned'      => $r['pinned_at'] !== null,
        ];
    }
    return $out;
}

/**
 * Změna stavu jedné zmínky: $read = true (přečteno), false (nepřečteno, i po otevření úkolu zůstane), null (beze změny);
 * $pinned = true/false/null stejně. Vrací false, když taková zmínka člověka neexistuje.
 */
function mention_set_state(int $commentId, int $personId, ?bool $read, ?bool $pinned): bool
{
    $pdo = db();
    $st  = $pdo->prepare('SELECT 1 FROM comment_mentions WHERE comment_id = ? AND person_id = ?');
    $st->execute([$commentId, $personId]);
    if (!$st->fetchColumn()) {
        return false;
    }
    if ($read === true) {
        $pdo->prepare('UPDATE comment_mentions SET read_at = COALESCE(read_at, ?), hold = 0 WHERE comment_id = ? AND person_id = ?')
            ->execute([now_iso(), $commentId, $personId]);
    } elseif ($read === false) {
        $pdo->prepare('UPDATE comment_mentions SET read_at = NULL, hold = 1 WHERE comment_id = ? AND person_id = ?')
            ->execute([$commentId, $personId]);
    }
    if ($pinned !== null) {
        $pdo->prepare('UPDATE comment_mentions SET pinned_at = ? WHERE comment_id = ? AND person_id = ?')
            ->execute([$pinned ? now_iso() : null, $commentId, $personId]);
    }
    return true;
}

/* ---- Komentáře k úkolům a zmínky (@) ---- */

const COMMENT_MAX = 2000;

/** Zmínky jsou v textu uložené jako @[id člověka]; zobrazení z nich dělá aktuální jméno. */
function comment_mention_ids(string $body): array
{
    preg_match_all('/@\[(\d{1,9})\]/', $body, $m);
    return array_values(array_unique(array_map('intval', $m[1])));
}

/** Člověk, kterého lze zmínit: existuje a nepatří jen smazané kategorii. */
function mentionable_person(int $id): ?array
{
    $p = get_person($id);
    if (!$p) {
        return null;
    }
    if ($p['category_id'] !== null && !get_category((int) $p['category_id'])) {
        return null;
    }
    return $p;
}

/** Text komentáře pro Discord / prostý text: @[id] → @Jméno. */
function comment_plain_text(string $body): string
{
    return preg_replace_callback('/@\[(\d{1,9})\]/', function ($m) {
        $p = get_person((int) $m[1]);
        return '@' . ($p ? $p['name'] : '(odebraný člověk)');
    }, $body);
}

function comments_for_task(int $taskId): array
{
    $pdo = db();
    $men = [];
    $st  = $pdo->prepare('SELECT m.comment_id, m.person_id FROM comment_mentions m JOIN comments c ON c.id = m.comment_id WHERE c.task_id = ?');
    $st->execute([$taskId]);
    foreach ($st->fetchAll() as $m) {
        $men[(int) $m['comment_id']][] = (int) $m['person_id'];
    }
    $st = $pdo->prepare('SELECT id, author_kind, author_ref, author_name, body, created_at FROM comments WHERE task_id = ? ORDER BY id');
    $st->execute([$taskId]);
    $out = [];
    foreach ($st->fetchAll() as $c) {
        $out[] = [
            'id'               => (int) $c['id'],
            'author_kind'      => $c['author_kind'],
            'author_ref'       => (int) $c['author_ref'],
            'author_name'      => $c['author_name'],
            'body'             => $c['body'],
            'created_at'       => $c['created_at'],
            'mentions'         => $men[(int) $c['id']] ?? [],
        ];
    }
    return $out;
}

/** Stav zmínek daného člověka u úkolu: id komentáře => [read, pinned]. */
function mention_states(int $taskId, int $personId): array
{
    $st = db()->prepare('SELECT m.comment_id, m.read_at, m.pinned_at FROM comment_mentions m JOIN comments c ON c.id = m.comment_id
        WHERE c.task_id = ? AND m.person_id = ?');
    $st->execute([$taskId, $personId]);
    $out = [];
    foreach ($st->fetchAll() as $r) {
        $out[(int) $r['comment_id']] = ['read' => $r['read_at'] !== null, 'pinned' => $r['pinned_at'] !== null];
    }
    return $out;
}

/** Označí zmínky daného člověka u úkolu za přečtené. Vrací, kolik jich bylo nepřečtených. */
function mark_mentions_read(int $taskId, int $personId): int
{
    $st = db()->prepare('UPDATE comment_mentions SET read_at = ? WHERE person_id = ? AND read_at IS NULL AND hold = 0
        AND comment_id IN (SELECT id FROM comments WHERE task_id = ?)');
    $st->execute([now_iso(), $personId, $taskId]);
    return $st->rowCount();
}

/* ---- Ochrana přihlášení před hádáním hesla ---- */

function login_ip(): string
{
    return substr((string) ($_SERVER['REMOTE_ADDR'] ?? 'cli'), 0, 64);
}

/** Příliš mnoho špatných pokusů z jedné adresy za posledních 15 minut? (Při chybě databáze nezamyká.) */
function login_throttled(): bool
{
    try {
        $pdo = db();
        $pdo->prepare('DELETE FROM login_fails WHERE at < ?')->execute([time() - 900]);
        $st = $pdo->prepare('SELECT COUNT(*) FROM login_fails WHERE ip = ?');
        $st->execute([login_ip()]);
        return (int) $st->fetchColumn() >= max(3, (int) cfg('login_max_fails', 12));
    } catch (Throwable $e) {
        return false;
    }
}

function login_failed(): void
{
    try {
        db()->prepare('INSERT INTO login_fails (ip, at) VALUES (?, ?)')->execute([login_ip(), time()]);
    } catch (Throwable $e) {
        // nevadí
    }
}

function login_ok(): void
{
    try {
        db()->prepare('DELETE FROM login_fails WHERE ip = ?')->execute([login_ip()]);
    } catch (Throwable $e) {
        // nevadí
    }
}

/**
 * Nastaví úkolu spolupachatele (hlavní pachatel mezi nimi být nemůže).
 */
function set_helpers(int $taskId, array $ids, ?int $assigneeId): array
{
    $pdo   = db();
    $clean = [];
    foreach ($ids as $i) {
        $i = (int) $i;
        if ($i > 0 && $i !== $assigneeId && get_person($i)) {
            $clean[$i] = $i;
        }
    }
    $pdo->prepare('DELETE FROM task_helpers WHERE task_id = ?')->execute([$taskId]);
    $ins = $pdo->prepare('INSERT INTO task_helpers (task_id, person_id) VALUES (?, ?)');
    foreach ($clean as $i) {
        $ins->execute([$taskId, $i]);
    }
    return array_values($clean);
}

/**
 * Vloží úkol do kategorie před úkol $beforeId (nebo na konec) a přečísluje pozice.
 */
/** Slovo, které je nutné napsat před smazáním kategorie spolu s jejími úkoly. */
const DELETE_CONFIRM_WORD = 'kahlua';

function confirm_word_ok($word): bool
{
    return is_string($word) && mb_strtolower(trim($word)) === DELETE_CONFIRM_WORD;
}

/**
 * Smaže úkoly podle podmínky (např. 'category_id = ?') i všechno, co k nim patří.
 * Závislé řádky maže výslovně, takže to funguje i na hostingu, kde SQLite nevynucuje kaskádové mazání.
 * Volat uvnitř transakce.
 */
function delete_tasks_where(string $where, array $args): void
{
    $pdo = db();
    $sub = 'SELECT id FROM tasks WHERE ' . $where;
    photos_forget('SELECT file FROM task_photos WHERE task_id IN (' . $sub . ')', $args);
    foreach (['task_photos', 'task_helpers', 'task_links', 'reminders_sent', 'subtasks', 'task_log'] as $table) {
        $pdo->prepare('DELETE FROM ' . $table . ' WHERE task_id IN (' . $sub . ')')->execute($args);
    }
    $pdo->prepare('DELETE FROM comment_mentions WHERE comment_id IN (SELECT id FROM comments WHERE task_id IN (' . $sub . '))')->execute($args);
    $pdo->prepare('DELETE FROM comments WHERE task_id IN (' . $sub . ')')->execute($args);
    $pdo->prepare('DELETE FROM tasks WHERE ' . $where)->execute($args);
}

function place_task(int $taskId, int $catId, ?int $beforeId): void
{
    $pdo = db();
    $cur = $pdo->prepare('SELECT category_id FROM tasks WHERE id = ?');
    $cur->execute([$taskId]);
    if ((int) $cur->fetchColumn() !== $catId) {
        // jiná kategorie = jiné heslo k projektu: označení „viditelný“ se nesmí přenést
        $pdo->prepare('UPDATE tasks SET shared = 0, praktikant_shared = 0 WHERE id = ?')->execute([$taskId]);
    }
    $st  = $pdo->prepare('SELECT id FROM tasks WHERE category_id = ? AND id <> ? AND deleted_at IS NULL ORDER BY position, id');
    $st->execute([$catId, $taskId]);
    $out      = [];
    $inserted = false;
    foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $id) {
        $id = (int) $id;
        if ($beforeId !== null && $id === $beforeId) {
            $out[]    = $taskId;
            $inserted = true;
        }
        $out[] = $id;
    }
    if (!$inserted) {
        $out[] = $taskId;
    }
    $upd = $pdo->prepare('UPDATE tasks SET category_id = ?, position = ? WHERE id = ?');
    foreach ($out as $i => $id) {
        $upd->execute([$catId, $i + 1, $id]);
    }
}

function place_category(int $catId, ?int $beforeId): void
{
    $pdo = db();
    $st  = $pdo->prepare('SELECT id FROM categories WHERE id <> ? AND deleted_at IS NULL ORDER BY position, id');
    $st->execute([$catId]);
    $out      = [];
    $inserted = false;
    foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $id) {
        $id = (int) $id;
        if ($beforeId !== null && $id === $beforeId) {
            $out[]    = $catId;
            $inserted = true;
        }
        $out[] = $id;
    }
    if (!$inserted) {
        $out[] = $catId;
    }
    $upd = $pdo->prepare('UPDATE categories SET position = ? WHERE id = ?');
    foreach ($out as $i => $id) {
        $upd->execute([$i + 1, $id]);
    }
}

function next_task_position(int $catId): float
{
    $st = db()->prepare('SELECT COALESCE(MAX(position), 0) + 1 FROM tasks WHERE category_id = ? AND deleted_at IS NULL');
    $st->execute([$catId]);
    return (float) $st->fetchColumn();
}

/* ------------------------------------------------------------------ */
/*  Statistiky                                                         */
/* ------------------------------------------------------------------ */

/**
 * Data pro okno se statistikami: celá historie splnění (kdo, kdy, kde, s jakou smrtolajnou)
 * a časy zadání úkolů. Čas je „nástěnný“ v časové zóně aplikace (Y-m-d H:i:s), skládá se z něj v prohlížeči.
 */
function fetch_stats(): array
{
    $pdo = db();

    $people = [];
    foreach ($pdo->query('SELECT id, name, color, offered FROM people')->fetchAll() as $p) {
        $people[(int) $p['id']] = ['id' => (int) $p['id'], 'name' => (string) $p['name'], 'color' => (string) $p['color'],
            'active' => true, 'offered' => (int) $p['offered'] === 1];
    }
    $cats = [];
    foreach ($pdo->query('SELECT id, name, color FROM categories WHERE deleted_at IS NULL ORDER BY position, id')->fetchAll() as $c) {
        $cats[(int) $c['id']] = ['id' => (int) $c['id'], 'name' => (string) $c['name'], 'color' => (string) $c['color'], 'active' => true];
    }

    $who = [];   // completion_id => ['m' => ?int, 'h' => int[]]
    foreach ($pdo->query('SELECT completion_id, person_id, person_name, role FROM completion_people ORDER BY completion_id, person_id')->fetchAll() as $r) {
        $cid = (int) $r['completion_id'];
        $pid = (int) $r['person_id'];
        if (!isset($people[$pid])) {   // člověk už není v seznamu, ale v historii zůstal
            $people[$pid] = ['id' => $pid, 'name' => (string) $r['person_name'], 'color' => '#8a9a94', 'active' => false, 'offered' => false];
        }
        if ($r['role'] === 'main') {
            $who[$cid]['m'] = $pid;
        } else {
            $who[$cid]['h'][] = $pid;
        }
    }

    $out = [];
    foreach ($pdo->query('SELECT id, task_id, title, completed_at, created_at, due_date, category_id, category_name FROM completions ORDER BY completed_at, id')->fetchAll() as $r) {
        $id  = (int) $r['id'];
        $kid = $r['category_id'] === null ? null : (int) $r['category_id'];
        if ($kid !== null && !isset($cats[$kid])) {
            $cats[$kid] = ['id' => $kid, 'name' => (string) $r['category_name'] !== '' ? (string) $r['category_name'] : 'Smazaná kategorie', 'color' => '#8a9a94', 'active' => false];
        }
        $out[] = [
            'i' => $id,
            't' => (string) $r['completed_at'],
            'c' => $r['created_at'],
            'd' => $r['due_date'],
            'k' => $kid,
            'm' => $who[$id]['m'] ?? null,
            'h' => $who[$id]['h'] ?? [],
            'n' => mb_substr((string) $r['title'], 0, 120),
        ];
    }

    // Kdy se úkoly zadávaly: stávající úkoly + splněné úkoly, které už byly smazány. Smazané nesplněné úkoly
    // (jsou v koši) se do statistik nepočítají; splněné ano, i když je smazán úkol nebo celá kategorie.
    $created = $pdo->query(
        'SELECT created_at FROM tasks WHERE deleted_at IS NULL OR completed_at IS NOT NULL
         UNION ALL
         SELECT created_at FROM completions WHERE task_id IS NULL OR task_id NOT IN (SELECT id FROM tasks)'
    )->fetchAll(PDO::FETCH_COLUMN);
    $created = array_values(array_filter(array_map('strval', $created), fn($v) => $v !== ''));
    sort($created);

    return [
        'now'         => now_iso(),
        'today'       => (new DateTimeImmutable('today', tz()))->format('Y-m-d'),
        'done_total'  => (int) meta_get('done_total', '0'),
        'recorded'    => count($out),
        'step'        => PERSONAL_STEP,
        'completions' => $out,
        'created'     => $created,
        'people'      => array_values($people),
        'categories'  => array_values($cats),
    ];
}

/* ------------------------------------------------------------------ */
/*  Kolo 9: opakování, podúkoly, historie změn, šablony, odběry kalendáře */
/* ------------------------------------------------------------------ */

/** Jednotky opakování (klíč → slovo pro historii a zprávy). */
const RECUR_UNITS = ['day' => 'den', 'week' => 'týden', 'month' => 'měsíc', 'year' => 'rok'];
const RECUR_EVERY_MAX = 365;
const SUBTASK_MAX      = 50;
const SUBTASK_TEXT_MAX = 1000;
const TEMPLATE_MAX      = 60;
const TEMPLATE_NAME_MAX = 300;   // název šablony je zároveň názvem úkolu (ten smí mít 300 znaků)
const TASK_LOG_KEEP     = 300;

/** Slovní popis opakování pro historii a zprávy: „každý týden“, „každé 2 měsíce“… */
function recur_label(int $every, string $unit): string
{
    if ($every < 1 || !isset(RECUR_UNITS[$unit])) {
        return 'neopakuje se';
    }
    $one  = ['day' => 'každý den', 'week' => 'každý týden', 'month' => 'každý měsíc', 'year' => 'každý rok'];
    if ($every === 1) {
        return $one[$unit];
    }
    $few  = ['day' => 'dny', 'week' => 'týdny', 'month' => 'měsíce', 'year' => 'roky'];
    $many = ['day' => 'dní', 'week' => 'týdnů', 'month' => 'měsíců', 'year' => 'let'];
    return ($every <= 4 ? 'každé ' : 'každých ') . $every . ' ' . ($every <= 4 ? $few[$unit] : $many[$unit]);
}

/**
 * Ověří opakování z API. Prázdné / nulové = vypnuto. Vrací [every, unit, chyba]; při chybě je every null.
 */
function clean_recur($every, $unit): array
{
    $every = (int) $every;
    $unit  = (string) $unit;
    if ($every < 1 && $unit === '') {
        return [0, '', null];
    }
    if ($every < 1) {
        return [0, '', null];
    }
    if (!isset(RECUR_UNITS[$unit])) {
        return [null, null, 'Neznámá jednotka opakování.'];
    }
    if ($every > RECUR_EVERY_MAX) {
        return [null, null, 'Opakování nejvýš každých ' . RECUR_EVERY_MAX . '.'];
    }
    return [$every, $unit, null];
}

/** Datum řady: $anchor + $k × (every jednotek). U měsíců a let se drží původní den v měsíci (31. → 28. → zase 31.). */
function recur_add(string $anchor, int $k, int $every, string $unit): string
{
    $a = new DateTimeImmutable($anchor . ' 00:00:00', tz());
    if ($unit === 'day' || $unit === 'week') {
        $days = $k * $every * ($unit === 'week' ? 7 : 1);
        return $a->modify(($days >= 0 ? '+' : '') . $days . ' days')->format('Y-m-d');
    }
    $months = $k * $every * ($unit === 'year' ? 12 : 1);
    $tot    = (int) $a->format('Y') * 12 + ((int) $a->format('n') - 1) + $months;
    $ny     = intdiv($tot, 12);
    $nm     = $tot % 12 + 1;
    $dim    = (int) (new DateTimeImmutable(sprintf('%04d-%02d-01 00:00:00', $ny, $nm), tz()))->format('t');
    return sprintf('%04d-%02d-%02d', $ny, $nm, min((int) $a->format('j'), $dim));
}

/**
 * Smrtolajna další úlohy řady: první datum řady, které je po dosavadní smrtolajně a není v minulosti
 * (úkol splněný s velkým zpožděním tak nevyrobí hned další zpožděný, zmeškané termíny se přeskočí).
 */
function recur_next_date(string $anchor, int $every, string $unit, string $oldDue, string $today): string
{
    if ($anchor === '' || !valid_date($anchor)) {
        $anchor = $oldDue;
    }
    for ($k = 1; $k < 6000; $k++) {
        $c = recur_add($anchor, $k, $every, $unit);
        if ($c > $oldDue && $c >= $today) {
            return $c;
        }
    }
    return recur_add($oldDue, 1, $every, $unit);
}

/* ---------- Smrtolajna ke konkrétnímu datu v časovém bloku ---------- */

/**
 * „Pevné datum“ šablony (místo „za X dní od založení“): úkol dostane smrtolajnu v konkrétní den časového bloku,
 * a protože se řada počítá od téhle smrtolajny, další rok je to zase třeba 30. 9.
 *   Y:MM-DD = den a měsíc (každý rok; u šablony bez opakování nejbližší takové datum)
 *   M:DD    = den v měsíci (opakování po měsících; 29.–31. se v kratších měsících zkrátí na poslední den)
 *   W:N     = den v týdnu, 1 = pondělí … 7 = neděle (opakování po týdnech)
 */
function capped_date(int $y, int $m, int $d): string
{
    $dim = (int) (new DateTimeImmutable(sprintf('%04d-%02d-01 00:00:00', $y, $m), tz()))->format('t');
    return sprintf('%04d-%02d-%02d', $y, $m, min($d, $dim));
}

/** Ověří pevné datum vzhledem k opakování šablony. Vrací [řetězec | null (nic nezadáno), chyba | null]. */
function clean_due_fixed($raw, int $every, string $unit): array
{
    $raw = trim((string) $raw);
    if ($raw === '') {
        return [null, null];
    }
    if ($every > 0 && $unit === 'day') {
        return [null, 'Opakování po dnech nejde vázat na konkrétní datum, zadej smrtolajnu za počet dní od založení.'];
    }
    if (!preg_match('/^([YMW]):(.+)$/', $raw, $m)) {
        return [null, 'Neplatné datum smrtolajny.'];
    }
    $need = ($every > 0 && $unit === 'month') ? 'M' : (($every > 0 && $unit === 'week') ? 'W' : 'Y');
    if ($m[1] !== $need) {
        return [null, 'Datum smrtolajny neodpovídá zvolenému opakování.'];
    }
    if ($need === 'Y') {
        if (!preg_match('/^(\d{1,2})-(\d{1,2})$/', $m[2], $p) || !checkdate((int) $p[1], (int) $p[2], 2024)) {
            return [null, 'Neplatný den nebo měsíc smrtolajny.'];
        }
        return [sprintf('Y:%02d-%02d', (int) $p[1], (int) $p[2]), null];
    }
    $n = (int) $m[2];
    if (!ctype_digit($m[2]) || $n < 1 || $n > ($need === 'M' ? 31 : 7)) {
        return [null, $need === 'M' ? 'Den v měsíci je 1 až 31.' : 'Den v týdnu je 1 (pondělí) až 7 (neděle).'];
    }
    return [$need . ':' . $n, null];
}

/** Nejbližší datum (dnes včetně) podle pevného data; null, když je zápis neplatný. */
function fixed_next_date(string $fixed, string $today): ?string
{
    if (!valid_date($today) || !preg_match('/^([YMW]):(.+)$/', $fixed, $m)) {
        return null;
    }
    [$y, $mo, $d] = array_map('intval', explode('-', $today));
    if ($m[1] === 'Y' && preg_match('/^(\d{2})-(\d{2})$/', $m[2], $p)) {
        if (!checkdate((int) $p[1], (int) $p[2], 2024)) {
            return null;
        }
        $c = capped_date($y, (int) $p[1], (int) $p[2]);
        return $c >= $today ? $c : capped_date($y + 1, (int) $p[1], (int) $p[2]);
    }
    if ($m[1] === 'M' && ctype_digit($m[2])) {
        if ((int) $m[2] < 1 || (int) $m[2] > 31) {
            return null;
        }
        $c = capped_date($y, $mo, (int) $m[2]);
        if ($c >= $today) {
            return $c;
        }
        return $mo === 12 ? capped_date($y + 1, 1, (int) $m[2]) : capped_date($y, $mo + 1, (int) $m[2]);
    }
    if ($m[1] === 'W' && ctype_digit($m[2]) && (int) $m[2] >= 1 && (int) $m[2] <= 7) {
        $t     = new DateTimeImmutable($today . ' 00:00:00', tz());
        $delta = (((int) $m[2]) - (int) $t->format('N') + 7) % 7;
        return $t->modify('+' . $delta . ' days')->format('Y-m-d');
    }
    return null;
}

/**
 * Kotva řady pro „den v měsíci“: když první smrtolajna vyšla na kratší měsíc (31. → 28.), řada se musí počítat
 * od data, které ten den opravdu má, jinak by zůstala na 28. Pro ostatní případy vrací $due beze změny.
 */
function recur_anchor_for_day(string $due, int $every, string $unit, int $day): string
{
    if ($day < 29 || $day > 31 || !in_array($unit, ['month', 'year'], true) || $every < 1 || !valid_date($due)) {
        return $due;
    }
    [$y, $mo, $d] = array_map('intval', explode('-', $due));
    if ($d >= $day) {
        return $due;
    }
    if ($unit === 'month') {
        $tot = $y * 12 + ($mo - 1);
        for ($j = 1; $j <= 48; $j++) {
            $t  = $tot - $j * $every;
            $ny = intdiv($t, 12);
            $nm = $t % 12 + 1;
            if ($ny >= 1970 && checkdate($nm, $day, $ny)) {
                return sprintf('%04d-%02d-%02d', $ny, $nm, $day);
            }
        }
        return $due;
    }
    for ($j = 1; $j <= 100; $j++) {
        $ny = $y - $j * $every;
        if ($ny >= 1970 && checkdate($mo, $day, $ny)) {
            return sprintf('%04d-%02d-%02d', $ny, $mo, $day);
        }
    }
    return $due;
}

/** Slovní popis pevného data pro historii a zprávy: „30. 9.“, „15. dne v měsíci“, „v úterý“. */
function due_fixed_label(?string $fixed): string
{
    if ($fixed === null || !preg_match('/^([YMW]):(.+)$/', $fixed, $m)) {
        return '';
    }
    if ($m[1] === 'Y' && preg_match('/^(\d{2})-(\d{2})$/', $m[2], $p)) {
        return (int) $p[2] . '. ' . (int) $p[1] . '.';
    }
    if ($m[1] === 'M') {
        return (int) $m[2] . '. dne v měsíci';
    }
    $w = [1 => 'v pondělí', 2 => 'v úterý', 3 => 've středu', 4 => 've čtvrtek', 5 => 'v pátek', 6 => 'v sobotu', 7 => 'v neděli'];
    return $w[(int) $m[2]] ?? '';
}

/* ---------- Podúkoly ---------- */

function get_subtasks(int $taskId): array
{
    $st = db()->prepare('SELECT id, text, done FROM subtasks WHERE task_id = ? ORDER BY position, id');
    $st->execute([$taskId]);
    return array_map(fn($r) => ['id' => (int) $r['id'], 'text' => (string) $r['text'], 'done' => (int) $r['done'] === 1], $st->fetchAll());
}

/* ---- Fotky k úkolu ---- */

const PHOTO_MAX_PER_TASK = 12;    // nejvíc fotek u jednoho úkolu
const PHOTO_SIDE_MAX     = 1920;  // delší strana po zmenšení (px)
const PHOTO_THUMB_SIDE   = 480;

function photo_dir(): string
{
    $d = __DIR__ . '/data/photos';
    if (!is_dir($d)) {
        @mkdir($d, 0755, true);
    }
    // Pojistka navíc k data/.htaccess: fotky nejdou stáhnout přímo, jen přes api.php s přihlášením.
    if (is_dir($d) && !is_file($d . '/.htaccess')) {
        @file_put_contents($d . '/.htaccess', "<IfModule mod_authz_core.c>\n    Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n    Order allow,deny\n    Deny from all\n</IfModule>\n");
    }
    return $d;
}

/** Největší povolená fotka v bajtech (config 'photo_max_mb', výchozí 8 MB; klient ji stejně zmenší na stovky kB). */
function photo_max_bytes(): int
{
    return (int) round(max(1, min(64, (float) cfg('photo_max_mb', 8))) * 1048576);
}

/** Cesta k souboru fotky; jen bezpečný název (náhodné hex znaky), nic jiného se z databáze na disk nepustí. */
function photo_path(string $file, bool $thumb = false): string
{
    if (!preg_match('/^[a-f0-9]{16,40}\.(jpg|png|webp)$/', $file)) {
        return '';
    }
    $f = photo_dir() . '/' . $file;
    return $thumb ? preg_replace('/\.(jpg|png|webp)$/', '-t.jpg', $f) : $f;
}

function get_photos(int $taskId): array
{
    $st = db()->prepare('SELECT id, w, h, by_name, created_at FROM task_photos WHERE task_id = ? ORDER BY id');
    $st->execute([$taskId]);
    return array_map(fn($r) => ['id' => (int) $r['id'], 'w' => (int) $r['w'], 'h' => (int) $r['h'], 'by' => (string) $r['by_name'], 'at' => (string) $r['created_at']], $st->fetchAll());
}

function get_photo(int $id): ?array
{
    $st = db()->prepare('SELECT id, task_id, file, w, h, size, by_name, created_at FROM task_photos WHERE id = ?');
    $st->execute([$id]);
    $r = $st->fetch();
    return $r ?: null;
}

/** Soubory fotek, které se smažou po dokončení transakce (aby se při vrácení změn nepřišlo o fotky, které v databázi zůstaly). */
function photos_forget(string $selectSql, array $args): void
{
    static $queue = [], $hooked = false;
    $st = db()->prepare($selectSql);
    $st->execute($args);
    foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $file) {
        $queue[] = (string) $file;
    }
    if (!$hooked) {
        $hooked = true;
        register_shutdown_function(function () use (&$queue) {
            try {
                if (db()->inTransaction()) {
                    return;
                }
                foreach ($queue as $file) {
                    foreach ([photo_path($file), photo_path($file, true)] as $p) {
                        if ($p !== '' && is_file($p)) {
                            @unlink($p);
                        }
                    }
                }
            } catch (Throwable $e) {
                error_log('ukolnicek fotky: ' . $e->getMessage());
            }
        });
    }
}

/**
 * Přijme nahraný soubor a uloží ho jako fotku úkolu. Vrací [fotka, chyba].
 * S rozšířením GD se fotka dekóduje, zmenší a znovu uloží jako JPEG (zmizí z ní GPS a jiná skrytá data, a nemůže to být nic než obrázek);
 * bez GD se přijme jen hotový JPEG/PNG/WebP a uloží se tak, jak je.
 */
function photo_store(int $taskId, string $tmp, string $by): array
{
    if (!is_uploaded_file($tmp) && !defined('ZMRT_TEST_UPLOAD')) {
        return [null, 'Soubor se nenahrál.'];
    }
    $size = (int) @filesize($tmp);
    if ($size <= 0) {
        return [null, 'Soubor je prázdný.'];
    }
    if ($size > photo_max_bytes()) {
        return [null, 'Fotka je moc velká (nejvíc ' . (int) round(photo_max_bytes() / 1048576) . ' MB).'];
    }
    $info = @getimagesize($tmp);
    if (!$info || !in_array((int) $info[2], [IMAGETYPE_JPEG, IMAGETYPE_PNG, IMAGETYPE_WEBP], true)) {
        return [null, 'Tohle není fotka (povolené jsou JPEG, PNG a WebP; fotky z iPhonu ve formátu HEIC prohlížeč sám převede).'];
    }
    [$w, $h] = [(int) $info[0], (int) $info[1]];
    if ($w < 1 || $h < 1 || $w * $h > 64000000) {
        return [null, 'Fotka má nesmyslné rozměry.'];
    }
    $base = bin2hex(random_bytes(12));
    $dir  = photo_dir();
    if (!is_dir($dir) || !is_writable($dir)) {
        return [null, 'Na serveru se nedá zapisovat do složky data/photos.'];
    }
    $gd = function_exists('imagecreatefromstring') && function_exists('imagejpeg');
    if ($gd) {
        $src = @imagecreatefromstring((string) file_get_contents($tmp));
        if (!$src) {
            return [null, 'Fotku se nepodařilo přečíst.'];
        }
        if ((int) $info[2] === IMAGETYPE_JPEG && function_exists('exif_read_data') && function_exists('imagerotate')) {
            // Fotka z telefonu nese otočení v EXIFu; po překódování se musí otočit doopravdy.
            $ex  = @exif_read_data($tmp);
            $ori = (int) ($ex['Orientation'] ?? 1);
            $deg = [3 => 180, 6 => 270, 8 => 90][$ori] ?? 0;
            if ($deg > 0 && ($rot = @imagerotate($src, $deg, 0))) {
                imagedestroy($src);
                $src = $rot;
                if ($deg !== 180) {
                    [$w, $h] = [$h, $w];
                }
            }
        }
        $scale = min(1, PHOTO_SIDE_MAX / max($w, $h));
        $nw    = max(1, (int) round($w * $scale));
        $nh    = max(1, (int) round($h * $scale));
        $dst   = imagecreatetruecolor($nw, $nh);
        imagefill($dst, 0, 0, imagecolorallocate($dst, 255, 255, 255));   // průhlednost (PNG) na bílou
        imagecopyresampled($dst, $src, 0, 0, 0, 0, $nw, $nh, $w, $h);
        $file = $base . '.jpg';
        $ok   = imagejpeg($dst, $dir . '/' . $file, 85);
        // náhled
        $ts = min(1, PHOTO_THUMB_SIDE / max($nw, $nh));
        if ($ok && $ts < 1) {
            $tw = max(1, (int) round($nw * $ts));
            $th = max(1, (int) round($nh * $ts));
            $tm = imagecreatetruecolor($tw, $th);
            imagecopyresampled($tm, $dst, 0, 0, 0, 0, $tw, $th, $nw, $nh);
            @imagejpeg($tm, $dir . '/' . $base . '-t.jpg', 78);
            imagedestroy($tm);
        }
        imagedestroy($src);
        imagedestroy($dst);
        if (!$ok) {
            return [null, 'Fotku se nepodařilo uložit.'];
        }
        [$w, $h] = [$nw, $nh];
    } else {
        $ext  = (int) $info[2] === IMAGETYPE_PNG ? 'png' : ((int) $info[2] === IMAGETYPE_WEBP ? 'webp' : 'jpg');
        $file = $base . '.' . $ext;
        if (!@copy($tmp, $dir . '/' . $file)) {
            return [null, 'Fotku se nepodařilo uložit.'];
        }
    }
    $final = (int) @filesize($dir . '/' . $file);
    $pdo   = db();
    $pdo->prepare('INSERT INTO task_photos (task_id, file, w, h, size, by_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        ->execute([$taskId, $file, $w, $h, $final, mb_substr($by, 0, 80), $at = now_iso()]);
    return [['id' => (int) $pdo->lastInsertId(), 'w' => $w, 'h' => $h, 'by' => mb_substr($by, 0, 80), 'at' => $at], null];
}

function get_subtask(int $id): ?array
{
    $st = db()->prepare('SELECT id, task_id, text, done FROM subtasks WHERE id = ?');
    $st->execute([$id]);
    $r = $st->fetch();
    if (!$r) {
        return null;
    }
    return ['id' => (int) $r['id'], 'task_id' => (int) $r['task_id'], 'text' => (string) $r['text'], 'done' => (int) $r['done'] === 1];
}

/** Vloží podúkoly (texty, nebo pole s 'text' a 'done') na konec seznamu; vrací počet vložených. Prázdné a přebytečné vynechá. */
function add_subtasks(int $taskId, array $items): int
{
    $pdo = db();
    $st  = $pdo->prepare('SELECT COUNT(*), COALESCE(MAX(position), 0) FROM subtasks WHERE task_id = ?');
    $st->execute([$taskId]);
    [$n, $pos] = array_map('intval', $st->fetch(PDO::FETCH_NUM));
    $st->closeCursor();   // nedokončené čtení drží zámek databáze; kdo zároveň zapisuje, by souběžný zápis na pozadí „zamkl“ hned
    $ins   = $pdo->prepare('INSERT INTO subtasks (task_id, text, done, position) VALUES (?, ?, ?, ?)');
    $added = 0;
    foreach ($items as $it) {
        $text = clean_text(is_array($it) ? ($it['text'] ?? '') : $it, SUBTASK_TEXT_MAX);
        $text = trim(preg_replace('/\s+/u', ' ', $text) ?? '');
        if ($text === '' || $n + $added >= SUBTASK_MAX) {
            continue;
        }
        $ins->execute([$taskId, $text, is_array($it) && !empty($it['done']) ? 1 : 0, ++$pos]);
        $added++;
    }
    return $added;
}

/* ---------- Historie změn ---------- */

/** Kdo právě jedná (nastaví api.php po přihlášení; bez něj je autorem „Systém“, např. u opakování z cronu). */
function set_actor(string $kind, string $name): void
{
    $GLOBALS['UK_ACTOR'] = ['kind' => $kind, 'name' => $name];
}

function actor(): array
{
    return $GLOBALS['UK_ACTOR'] ?? ['kind' => 'system', 'name' => 'Systém'];
}

/** Zapíše řádek do historie úkolu. Selhání zápisu nikdy neshodí samotnou akci. */
function task_log(int $taskId, string $kind, string $detail, ?array $as = null): void
{
    try {
        $pdo = db();
        $a   = $as ?? actor();
        $pdo->prepare('INSERT INTO task_log (task_id, at, actor_kind, actor_name, kind, detail) VALUES (?, ?, ?, ?, ?, ?)')
            ->execute([$taskId, now_iso(), $a['kind'], mb_substr((string) $a['name'], 0, 80), $kind, mb_substr($detail, 0, 600)]);
        $pdo->prepare('DELETE FROM task_log WHERE task_id = ? AND id <= COALESCE((SELECT id FROM task_log WHERE task_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?), 0)')
            ->execute([$taskId, $taskId, TASK_LOG_KEEP]);
    } catch (Throwable $e) {
        error_log('ukolnicek historie: ' . $e->getMessage());
    }
}

function task_history(int $taskId, int $limit = 200): array
{
    $st = db()->prepare('SELECT id, at, actor_kind, actor_name, kind, detail FROM task_log WHERE task_id = ? ORDER BY id DESC LIMIT ' . max(1, $limit));
    $st->execute([$taskId]);
    return array_map(fn($r) => ['id' => (int) $r['id'], 'at' => (string) $r['at'], 'actor' => (string) $r['actor_name'],
        'actor_kind' => (string) $r['actor_kind'], 'kind' => (string) $r['kind'], 'detail' => (string) $r['detail']], $st->fetchAll());
}

function person_name_of(?int $id): string
{
    $p = get_person($id);
    return $p ? (string) $p['name'] : 'nikdo';
}

/** Zkrácený text do historie: „…“ a ořez. */
function log_q(string $s, int $max = 80): string
{
    $s = trim(preg_replace('/\s+/u', ' ', $s) ?? '');
    return '„' . (mb_strlen($s) > $max ? mb_substr($s, 0, $max - 1) . '…' : $s) . '“';
}

/**
 * Porovná úkol před a po úpravě (obojí z get_task) a zapíše změny do historie.
 * Popisy jsou záměrně v neutrálním tvaru („upraven popis“), jméno autora stojí zvlášť.
 */
function log_task_changes(array $old, array $new): void
{
    $id = (int) $new['id'];
    if ((string) $old['title'] !== (string) $new['title']) {
        task_log($id, 'title', 'název: ' . log_q((string) $old['title']) . ' → ' . log_q((string) $new['title']));
    }
    if ((string) $old['description'] !== (string) $new['description']) {
        task_log($id, 'description', $new['description'] === '' ? 'smazán popis' : 'upraven popis');
    }
    if ((string) ($old['due_date'] ?? '') !== (string) ($new['due_date'] ?? '') || (string) ($old['due_time'] ?? '') !== (string) ($new['due_time'] ?? '')) {
        task_log($id, 'due', 'smrtolajna: ' . (empty($old['due_date']) ? 'žádná' : fmt_due($old)) . ' → ' . (empty($new['due_date']) ? 'žádná' : fmt_due($new)));
    }
    if (($old['assignee_id'] ?? null) !== ($new['assignee_id'] ?? null)) {
        task_log($id, 'assignee', 'hlavní pachatel: ' . person_name_of($old['assignee_id'] ?? null) . ' → ' . person_name_of($new['assignee_id'] ?? null));
    }
    $addH = array_diff($new['helpers'], $old['helpers']);
    $delH = array_diff($old['helpers'], $new['helpers']);
    if ($addH || $delH) {
        $parts = [];
        if ($addH) {
            $parts[] = 'přidáni ' . implode(', ', array_map(fn($p) => person_name_of((int) $p), $addH));
        }
        if ($delH) {
            $parts[] = 'odebráni ' . implode(', ', array_map(fn($p) => person_name_of((int) $p), $delH));
        }
        task_log($id, 'helpers', 'spolupachatelé: ' . implode('; ', $parts));
    }
    if ((int) $old['category_id'] !== (int) $new['category_id']) {
        $a = get_category((int) $old['category_id'], true);
        $b = get_category((int) $new['category_id'], true);
        task_log($id, 'category', 'kategorie: ' . ($a ? $a['name'] : '?') . ' → ' . ($b ? $b['name'] : '?'));
    }
    if (json_encode($old['links']) !== json_encode($new['links'])) {
        task_log($id, 'links', 'upraveny odkazy');
    }
    if ((int) ($old['shared'] ?? 0) !== (int) ($new['shared'] ?? 0)) {
        task_log($id, 'shared', 'viditelnost pro heslo k projektu: ' . ((int) $new['shared'] === 1 ? 'zapnuta' : 'vypnuta'));
    }
    if ((int) ($old['praktikant_shared'] ?? 0) !== (int) ($new['praktikant_shared'] ?? 0)) {
        task_log($id, 'prak', 'viditelnost pro praktikanty: ' . ((int) $new['praktikant_shared'] === 1 ? 'zapnuta' : 'vypnuta'));
    }
    if ((int) ($old['in_progress'] ?? 0) !== (int) ($new['in_progress'] ?? 0)) {
        task_log($id, 'progress', (int) $new['in_progress'] === 1 ? 'stav: páchání dobra probíhá' : 'stav: páchání dobra neprobíhá');
    }
    if ((int) ($old['red_flag'] ?? 0) !== (int) ($new['red_flag'] ?? 0)) {
        task_log($id, 'red', (int) $new['red_flag'] === 1 ? 'označeno red flag 🚩 (velmi důležitý úkol)' : 'red flag zrušen');
    }
    if ((string) ($old['waiting_for'] ?? '') !== (string) ($new['waiting_for'] ?? '') || (string) ($old['waiting_until'] ?? '') !== (string) ($new['waiting_until'] ?? '')) {
        $wf = (string) ($new['waiting_for'] ?? '');
        task_log($id, 'waiting', $wf === '' ? 'čekání skončilo (úkol už na nikoho nečeká)'
            : 'čeká na: ' . log_q($wf) . (empty($new['waiting_until']) ? '' : ', připomene se ' . fmt_date($new['waiting_until'])));
    }
    if ((int) ($old['event_id'] ?? 0) !== (int) ($new['event_id'] ?? 0)) {
        $ev = !empty($new['event_id']) && function_exists('get_event') ? get_event((int) $new['event_id']) : null;
        task_log($id, 'event', $ev ? 'akce: ' . log_q($ev['name']) : 'úkol už nepatří k žádné akci');
    }
    if ((int) ($old['recur_every'] ?? 0) !== (int) ($new['recur_every'] ?? 0) || (string) ($old['recur_unit'] ?? '') !== (string) ($new['recur_unit'] ?? '')) {
        task_log($id, 'recur', 'opakování: ' . recur_label((int) $old['recur_every'], (string) $old['recur_unit'])
            . ' → ' . recur_label((int) $new['recur_every'], (string) $new['recur_unit']));
    }
}

/* ---------- Opakování ---------- */

/**
 * Po splnění opakovaného úkolu vyrobí další (stejná kategorie, řešitelé, odkazy, podúkoly bez odškrtnutí, red flag, viditelnost).
 * Vrací číslo nového úkolu, nebo null, když se nemá nic dělat (úkol se neopakuje, nemá smrtolajnu, další už existuje,
 * kategorie je vyřešená nebo smazaná).
 */
function spawn_recurrence(array $task): ?int
{
    $every = (int) ($task['recur_every'] ?? 0);
    $unit  = (string) ($task['recur_unit'] ?? '');
    if ($every < 1 || !isset(RECUR_UNITS[$unit]) || empty($task['due_date']) || !empty($task['deleted_at'])) {
        return null;
    }
    $cat = get_category((int) $task['category_id']);
    if (!$cat || (int) ($cat['solved'] ?? 0) === 1) {
        return null;
    }
    if (!empty($task['recur_next_id']) && get_task((int) $task['recur_next_id'], true)) {
        return null;   // další smrtolajna řady už existuje (i v koši), znovu se nevyrábí
    }
    $today  = (new DateTimeImmutable('today', tz()))->format('Y-m-d');
    $next   = recur_next_date((string) ($task['recur_anchor'] ?? ''), $every, $unit, (string) $task['due_date'], $today);
    $anchor = (string) (($task['recur_anchor'] ?? '') !== '' ? $task['recur_anchor'] : $task['due_date']);
    $pdo    = db();
    $now    = now_iso();
    $pdo->beginTransaction();
    try {
        $pdo->prepare('INSERT INTO tasks (category_id, title, description, assignee_id, due_date, due_time, position, created_at, updated_at,
                shared, praktikant_shared, red_flag, recur_every, recur_unit, recur_anchor)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([(int) $task['category_id'], $task['title'], $task['description'], $task['assignee_id'], $next, ($task['due_time'] ?? '') !== '' ? $task['due_time'] : null,
                next_task_position((int) $task['category_id']), $now, $now, (int) ($task['shared'] ?? 0), (int) ($task['praktikant_shared'] ?? 0),
                (int) ($task['red_flag'] ?? 0), $every, $unit, $anchor]);
        $newId = (int) $pdo->lastInsertId();
        due_alert_arm($newId);
        set_helpers($newId, $task['helpers'], $task['assignee_id']);
        set_links($newId, $task['links']);
        add_subtasks($newId, array_map(fn($s) => ['text' => $s['text'], 'done' => false], get_subtasks((int) $task['id'])));
        $pdo->prepare('UPDATE tasks SET recur_next_id = ? WHERE id = ?')->execute([$newId, (int) $task['id']]);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
    task_log((int) $task['id'], 'recur-next', 'opakování: vytvořena další smrtolajna ' . fmt_date($next), ['kind' => 'system', 'name' => 'Opakování']);
    task_log($newId, 'recur-from', 'vytvořeno opakováním (' . recur_label($every, $unit) . ') z úkolu č. ' . (int) $task['id'], ['kind' => 'system', 'name' => 'Opakování']);
    return $newId;
}

/**
 * Splněný opakovaný úkol se vrátil na nehotový: další smrtolajna, která z něj vznikla a nikdo se jí ještě nedotkl
 * (bez úprav, komentářů a odškrtnutých podúkolů), se zase smaže, ať se úkol nezdvojí. Vrací true, když se smazala.
 */
function unspawn_recurrence(array $task): bool
{
    $nid = (int) ($task['recur_next_id'] ?? 0);
    if ($nid < 1) {
        return false;
    }
    $pdo = db();
    $n   = get_task($nid, true);
    if (!$n) {
        $pdo->prepare('UPDATE tasks SET recur_next_id = NULL WHERE id = ?')->execute([(int) $task['id']]);
        return false;
    }
    // „Nedotčený“ = v historii je jen řádek o vzniku z opakování (každá úprava se do historie zapisuje), nikdo nekomentoval a nic nesplnil
    $cm = $pdo->prepare('SELECT (SELECT COUNT(*) FROM comments WHERE task_id = ?) + (SELECT COUNT(*) FROM task_log WHERE task_id = ? AND kind <> ?)');
    $cm->execute([$nid, $nid, 'recur-from']);
    $edits = (int) $cm->fetchColumn();
    $cm->closeCursor();
    $touched = $n['completed_at'] !== null || $n['deleted_at'] !== null || $edits > 0;
    if ($touched) {
        return false;
    }
    $pdo->beginTransaction();
    try {
        delete_tasks_where('id = ?', [$nid]);
        $pdo->prepare('UPDATE tasks SET recur_next_id = NULL WHERE id = ?')->execute([(int) $task['id']]);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
    return true;
}

/* ---------- Šablony úkolů ---------- */

/**
 * Vyčistí šablonu z API. Vrací [data, chyba]. due_days = smrtolajna za tolik dní od založení úkolu (null = bez smrtolajny).
 */
function clean_template($in): array
{
    $name = clean_text($in['name'] ?? '', TEMPLATE_NAME_MAX);
    if ($name === '') {
        return [null, 'Šablona potřebuje název.'];
    }
    // Název šablony je zároveň název úkolu (jedno pole); starší klienti posílají `title` zvlášť, ten se bere, když tam je.
    $title = clean_text($in['title'] ?? '', 300);
    if ($title === '') {
        $title = $name;
    }
    $subs = [];
    foreach ((array) ($in['subs'] ?? []) as $s) {
        $t = trim(preg_replace('/\s+/u', ' ', clean_text(is_array($s) ? ($s['text'] ?? '') : $s, SUBTASK_TEXT_MAX)) ?? '');
        if ($t !== '' && count($subs) < SUBTASK_MAX) {
            $subs[] = $t;
        }
    }
    $links = [];
    if (!empty($in['links'])) {
        [$links, $err] = clean_links($in['links']);
        if ($err !== null) {
            return [null, $err];
        }
    }
    [$every, $unit, $rerr] = clean_recur($in['recur_every'] ?? 0, $in['recur_unit'] ?? '');
    if ($rerr !== null) {
        return [null, $rerr];
    }
    [$fixed, $ferr] = clean_due_fixed($in['due_fixed'] ?? '', (int) $every, (string) $unit);
    if ($ferr !== null) {
        return [null, $ferr];
    }
    $dueDays = null;
    if ($fixed === null && isset($in['due_days']) && $in['due_days'] !== '' && $in['due_days'] !== null) {
        $dueDays = (int) $in['due_days'];
        if ($dueDays < 0 || $dueDays > 3650) {
            return [null, 'Smrtolajna za 0 až 3650 dní od založení.'];
        }
    }
    if ($every > 0 && $dueDays === null && $fixed === null) {
        return [null, 'Opakování potřebuje smrtolajnu: zadej datum, nebo za kolik dní od založení má být.'];
    }
    $dueTime = parse_due_time($in['due_time'] ?? null);
    if ($dueTime === false) {
        return [null, 'Čas smrtolajny musí být ve tvaru HH:MM (třeba 18:30).'];
    }
    if ($dueDays === null && $fixed === null) {
        $dueTime = null;   // bez smrtolajny čas nedává smysl
    }
    return [[
        'name' => $name, 'title' => $title, 'description' => clean_text($in['description'] ?? '', 5000),
        'subs' => $subs, 'links' => $links, 'red_flag' => !empty($in['red_flag']) ? 1 : 0,
        'recur_every' => $every, 'recur_unit' => $unit, 'due_days' => $dueDays, 'due_fixed' => $fixed, 'due_time' => $dueTime,
    ], null];
}

function template_row(array $r): array
{
    $fixed = isset($r['due_fixed']) && $r['due_fixed'] !== null && $r['due_fixed'] !== '' ? (string) $r['due_fixed'] : null;
    $today = (new DateTimeImmutable('today', tz()))->format('Y-m-d');
    return ['id' => (int) $r['id'], 'name' => (string) $r['name'], 'title' => (string) $r['title'], 'description' => (string) $r['description'],
        'subs' => json_decode((string) $r['subs'], true) ?: [], 'links' => json_decode((string) $r['links'], true) ?: [],
        'red_flag' => (int) $r['red_flag'] === 1, 'recur_every' => (int) $r['recur_every'], 'recur_unit' => (string) $r['recur_unit'],
        'due_days' => $r['due_days'] === null ? null : (int) $r['due_days'], 'due_time' => ($r['due_time'] ?? '') !== '' ? (string) $r['due_time'] : null,
        'due_fixed' => $fixed, 'due_next' => $fixed !== null ? fixed_next_date($fixed, $today) : null, 'today' => $today];
}

function templates_list(): array
{
    return array_map('template_row', db()->query('SELECT * FROM templates ORDER BY name COLLATE NOCASE, id')->fetchAll());
}

function get_template(int $id): ?array
{
    $st = db()->prepare('SELECT * FROM templates WHERE id = ?');
    $st->execute([$id]);
    $r = $st->fetch();
    return $r ? template_row($r) : null;
}

/* ---------- Odběry kalendáře (ICS) ---------- */

/** Adresa úkolníčku bez lomítka na konci: z config.php (base_url), jinak z právě probíhajícího požadavku. */
function app_base_url(): string
{
    $base = rtrim((string) cfg('base_url', ''), '/');
    if ($base !== '') {
        return $base;
    }
    $host = (string) ($_SERVER['HTTP_HOST'] ?? '');
    if ($host === '') {
        return 'https://oddiltitio.cz/zmrt';
    }
    $https = !empty($_SERVER['HTTPS']) || strtolower((string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https'
        || strpos((string) ($_SERVER['HTTP_CF_VISITOR'] ?? ''), 'https') !== false
        || !preg_match('/^(localhost|127\.|\[::1\])/', $host);
    $dir = rtrim(str_replace('\\', '/', dirname((string) ($_SERVER['SCRIPT_NAME'] ?? '/'))), '/');
    return ($https ? 'https://' : 'http://') . $host . $dir;
}

const CAL_KINDS = ['mine'];

function cal_account_key(array $who): string
{
    return $who['kind'] === 'super' ? 'super' : $who['kind'] . ':' . $who['ref'];
}

function cal_feed_url(string $token): string
{
    return app_base_url() . '/kalendar.php?t=' . $token;
}

function cal_feed_get(string $account, string $kind): ?array
{
    $st = db()->prepare('SELECT * FROM cal_feeds WHERE account = ? AND kind = ?');
    $st->execute([$account, $kind]);
    return $st->fetch() ?: null;
}

function cal_feed_by_token(string $token): ?array
{
    $st = db()->prepare('SELECT * FROM cal_feeds WHERE token = ?');
    $st->execute([$token]);
    return $st->fetch() ?: null;
}

/** Založí odběr (nebo mu vymění tajný klíč, když $regen); vrací token. */
function cal_feed_make(string $account, string $kind, bool $regen = false): string
{
    $pdo   = db();
    $token = bin2hex(random_bytes(16));
    $cur   = cal_feed_get($account, $kind);
    if ($cur && !$regen) {
        return (string) $cur['token'];
    }
    if ($cur) {
        $pdo->prepare('UPDATE cal_feeds SET token = ?, created_at = ?, last_fetch_at = NULL WHERE id = ?')->execute([$token, now_iso(), (int) $cur['id']]);
    } else {
        $pdo->prepare('INSERT INTO cal_feeds (account, kind, token, created_at) VALUES (?, ?, ?, ?)')->execute([$account, $kind, $token, now_iso()]);
    }
    return $token;
}

function cal_feed_remove(string $account, ?string $kind = null): void
{
    if ($kind === null) {
        db()->prepare('DELETE FROM cal_feeds WHERE account = ?')->execute([$account]);
    } else {
        db()->prepare('DELETE FROM cal_feeds WHERE account = ? AND kind = ?')->execute([$account, $kind]);
    }
}

/** Člověk, jehož smrtolajny odběr „moje“ ukazuje: osoba vedoucího, u superadmina ta, kterou si zvolil (0 = žádná). */
function cal_account_person(string $account): int
{
    if ($account === 'super') {
        return super_person_id();
    }
    if (preg_match('/^leader:(\d+)$/', $account, $m)) {
        $l = get_leader((int) $m[1]);
        return $l ? (int) $l['person_id'] : 0;
    }
    return 0;
}

function ics_text(string $s): string
{
    $s = str_replace(["\r\n", "\r"], "\n", $s);
    return str_replace(['\\', ';', ',', "\n"], ['\\\\', '\;', '\\,', '\\n'], $s);
}

/** Zalomí řádek ICS na 75 bajtů (po znacích, ne uprostřed UTF-8 znaku). */
function ics_fold(string $line): string
{
    if (strlen($line) <= 75) {
        return $line;
    }
    $out   = '';
    $first = true;
    while ($line !== '') {
        $take = mb_strcut($line, 0, $first ? 75 : 74, 'UTF-8');
        if ($take === '') {
            break;
        }
        $out .= ($first ? '' : "\r\n ") . $take;
        $line  = substr($line, strlen($take));
        $first = false;
    }
    return $out;
}

/** Úkoly pro odběr „moje“: nehotové, nesmazané, se smrtolajnou, mimo vyřešené kategorie, kde je člověk hlavní pachatel nebo spolupachatel. */
function cal_feed_tasks(array $feed): array
{
    $pdo = db();
    $pid = cal_account_person((string) $feed['account']);
    if ($pid < 1) {
        return [];
    }
    $st = $pdo->prepare('SELECT t.id FROM tasks t WHERE t.deleted_at IS NULL AND t.completed_at IS NULL AND t.due_date IS NOT NULL
        AND t.category_id NOT IN (SELECT id FROM categories WHERE solved = 1 OR deleted_at IS NOT NULL)
        AND (t.assignee_id = ? OR t.id IN (SELECT task_id FROM task_helpers WHERE person_id = ?)) ORDER BY t.due_date, t.id');
    $st->execute([$pid, $pid]);
    $out = [];
    foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $id) {
        if ($t = get_task((int) $id)) {
            $out[] = $t;
        }
    }
    return $out;
}

/**
 * Začátek a konec události pro Google Calendar API: celodenní, nebo (když má smrtolajna čas) půlhodinová od onoho času.
 * @return array{0:array,1:array}
 */
function cal_event_times(array $t, DateTimeImmutable $d0): array
{
    if (($t['due_time'] ?? '') === '') {
        return [['date' => $d0->format('Y-m-d')], ['date' => $d0->modify('+1 day')->format('Y-m-d')]];
    }
    $tz = (string) cfg('timezone', 'Europe/Prague');
    $s0 = new DateTimeImmutable($t['due_date'] . ' ' . $t['due_time'] . ':00', tz());
    return [['dateTime' => $s0->format('Y-m-d\TH:i:s'), 'timeZone' => $tz], ['dateTime' => $s0->modify('+30 minutes')->format('Y-m-d\TH:i:s'), 'timeZone' => $tz]];
}

/** Popis úkolu pro událost v kalendáři (řádky; společné pro odběr ICS i zápis do Google Kalendáře). */
function task_cal_lines(array $t): array
{
    $cat  = get_category((int) $t['category_id']);
    $tp   = [];
    $a    = get_person($t['assignee_id']);
    $desc = [];
    if ($cat) {
        $desc[] = 'Kategorie: ' . $cat['name'];
    }
    if (($t['due_time'] ?? '') !== '' && !empty($t['due_date'])) {
        $desc[] = 'Smrtolajna: ' . fmt_due($t);
    }
    if ($a) {
        $desc[] = 'Hlavní pachatel: ' . $a['name'];
    }
    foreach ($t['helpers'] as $hid) {
        if ($p = get_person((int) $hid)) {
            $tp[] = $p['name'];
        }
    }
    if ($tp) {
        $desc[] = 'Spolupachatelé: ' . implode(', ', $tp);
    }
    if ((int) $t['in_progress'] === 1) {
        $desc[] = 'Stav: páchání dobra probíhá';
    }
    if ((int) $t['recur_every'] > 0) {
        $desc[] = 'Opakuje se ' . recur_label((int) $t['recur_every'], (string) $t['recur_unit']);
    }
    $subs = get_subtasks((int) $t['id']);
    if ($subs) {
        $desc[] = 'Podúkoly: ' . count(array_filter($subs, fn($s) => $s['done'])) . '/' . count($subs);
    }
    if ($t['description'] !== '') {
        $desc[] = '';
        $desc[] = mb_strlen($t['description']) > 500 ? mb_substr($t['description'], 0, 499) . '…' : $t['description'];
    }
    $desc[] = '';
    $desc[] = app_base_url() . '/#task-' . $t['id'];
    return $desc;
}

/** Celý kalendář (.ics) pro odběr; události na celý den, červeně označené s 🚩 a vysokou prioritou. */
function build_ics(array $feed): string
{
    $host  = parse_url(app_base_url(), PHP_URL_HOST) ?: 'ukolnicek';
    $stamp = gmdate('Ymd\THis\Z');
    $L     = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Titio//zmrT//CS', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
        'X-WR-CALNAME:' . ics_text('zmrT: moje smrtolajny'), 'X-WR-TIMEZONE:' . (string) cfg('timezone', 'Europe/Prague'),
        'X-WR-CALDESC:' . ics_text('Nehotové úkoly, kde jsem hlavní pachatel nebo spolupachatel, a jejich smrtolajny.'),
        'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
    $hour  = max(0, min(23, (int) cfg('reminder_hour', 8)));
    foreach (cal_feed_tasks($feed) as $t) {
        $url   = app_base_url() . '/#task-' . $t['id'];
        $desc  = task_cal_lines($t);
        $d0    = new DateTimeImmutable($t['due_date'] . ' 00:00:00', tz());
        $timed = ($t['due_time'] ?? '') !== '';
        $tz    = (string) cfg('timezone', 'Europe/Prague');
        $L[]   = 'BEGIN:VEVENT';
        $L[]   = 'UID:uk-task-' . $t['id'] . '@' . $host;
        $L[]   = 'DTSTAMP:' . $stamp;
        if ($timed) {   // smrtolajna s časem je půlhodinová událost od onoho času (kalendáře nemají událost s nulovou délkou)
            $s0    = new DateTimeImmutable($t['due_date'] . ' ' . $t['due_time'] . ':00', tz());
            $L[]   = 'DTSTART;TZID=' . $tz . ':' . $s0->format('Ymd\THis');
            $L[]   = 'DTEND;TZID=' . $tz . ':' . $s0->modify('+30 minutes')->format('Ymd\THis');
        } else {
            $L[]   = 'DTSTART;VALUE=DATE:' . $d0->format('Ymd');
            $L[]   = 'DTEND;VALUE=DATE:' . $d0->modify('+1 day')->format('Ymd');
        }
        $L[]   = 'SUMMARY:' . ics_text(((int) $t['red_flag'] === 1 ? '🚩 ' : '') . $t['title']);
        $L[]   = 'DESCRIPTION:' . ics_text(implode("\n", $desc));
        $L[]   = 'URL:' . $url;
        $L[]   = 'TRANSP:TRANSPARENT';
        if ((int) $t['red_flag'] === 1) {
            $L[] = 'PRIORITY:1';
            $L[] = 'CATEGORIES:RED FLAG';
        }
        $L[]   = 'BEGIN:VALARM';
        $L[]   = 'ACTION:DISPLAY';
        $L[]   = 'DESCRIPTION:' . ics_text('Smrtolajna: ' . $t['title']);
        $L[]   = $timed ? 'TRIGGER:-PT15M' : 'TRIGGER:PT' . $hour . 'H';
        $L[]   = 'END:VALARM';
        $L[]   = 'END:VEVENT';
    }
    $L[] = 'END:VCALENDAR';
    return implode("\r\n", array_map('ics_fold', $L)) . "\r\n";
}

/* ---------- Pravidelná záloha ---------- */

/**
 * Denní záloha databáze do data/autozaloha-RRRRMMDD.sqlite (jednou za den, při prvním průchodu kolečka;
 * drží se posledních `backup_keep` záloh, výchozí 14). Vypíná se v config.php: 'backup_daily' => false.
 * Vrací název souboru, nebo null, když se dnes nic nedělo / nepovedlo.
 */
function auto_backup(bool $force = false): ?string
{
    if (!$force && !cfg('backup_daily', true)) {
        return null;
    }
    $today = (new DateTimeImmutable('now', tz()))->format('Y-m-d');
    if (!$force && meta_get('last_backup_date', '') === $today) {
        return null;
    }
    $pdo  = db();
    $dir  = __DIR__ . '/data';
    $name = 'autozaloha-' . str_replace('-', '', $today) . '.sqlite';
    $path = $dir . '/' . $name;
    if (is_file($path)) {
        @unlink($path);   // VACUUM INTO nepřepisuje
    }
    try {
        $pdo->exec('VACUUM INTO ' . $pdo->quote($path));
    } catch (Throwable $e) {
        try {
            $pdo->exec('PRAGMA wal_checkpoint(TRUNCATE)');
        } catch (Throwable $e2) {
            // nevadí
        }
        if (!@copy($dir . '/ukolnicek.sqlite', $path)) {
            error_log('ukolnicek záloha: ' . $e->getMessage());
            return null;
        }
    }
    if (!is_file($path) || filesize($path) < 1) {
        return null;
    }
    @chmod($path, 0600);
    meta_set('last_backup_date', $today);
    $keep  = max(1, (int) cfg('backup_keep', 14));
    $files = glob($dir . '/autozaloha-*.sqlite') ?: [];
    rsort($files, SORT_STRING);   // názvy mají datum, nejnovější první
    foreach (array_slice($files, $keep) as $old) {
        @unlink($old);
    }
    return $name;
}

/** Údaje o odběrech kalendáře pro přihlášeného (adresy jen k jeho vlastním odběrům). */
function cal_info_for(array $who): array
{
    $acc    = cal_account_key($who);
    $person = cal_account_person($acc);
    $out    = ['has_person' => $person > 0, 'feeds' => []];
    foreach (CAL_KINDS as $k) {
        $f = cal_feed_get($acc, $k);
        $out['feeds'][$k] = $f ? ['url' => cal_feed_url((string) $f['token']), 'count' => count(cal_feed_tasks($f)),
            'last_fetch_at' => $f['last_fetch_at']] : null;
    }
    // červeně označené úkoly bez smrtolajny se do kalendáře dostat nemohou
    $out['red_no_date'] = (int) db()->query('SELECT COUNT(*) FROM tasks WHERE red_flag = 1 AND completed_at IS NULL AND deleted_at IS NULL AND due_date IS NULL
        AND category_id NOT IN (SELECT id FROM categories WHERE solved = 1 OR deleted_at IS NOT NULL)')->fetchColumn();
    return $out;
}
