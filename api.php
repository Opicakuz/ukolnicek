<?php
/**
 * Úkolníček – JSON API (volá ho index.php přes fetch).
 */
require_once __DIR__ . '/notify.php';

zmrt_session_start();

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

function out($data, int $status = 200): void
{
    http_response_code($status);
    $json = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if (!empty($GLOBALS['ZMRT_OP'])) {   // offline fronta: výsledek se zapíše, ať se opakované odeslání neprovede podruhé
        try {
            op_finish((string) $GLOBALS['ZMRT_OP'], $status, (string) $json);
        } catch (Throwable $e) {
            error_log('ukolnicek op: ' . $e->getMessage());
        }
        $GLOBALS['ZMRT_OP'] = '';
    }
    if (defined('FLUSH_OUTBOX') && !function_exists('fastcgi_finish_request') && !function_exists('litespeed_finish_request')) {
        // Bez FastCGI uzavřeme odpověď ručně, ať prohlížeč nečeká na odesílání zpráv na Discord.
        header('Connection: close');
        header('Content-Length: ' . strlen($json));
    }
    echo $json;
    exit;
}

function fail(string $msg, int $status = 400): void
{
    out(['error' => $msg], $status);
}

/** Co smí dělat ten, kdo se přihlásil jen heslem k projektu (ostatní akce jen s hlavním heslem). Lidi přidávat nesmí; komentovat smí. */
const PROJECT_ACTIONS = ['state', 'task_update', 'task_move', 'task_complete', 'comments', 'comment_add', 'comment_delete', 'prefs_set', 'intro_done', 'sub_add', 'sub_update', 'sub_delete', 'sub_move', 'photo', 'photo_add', 'photo_delete'];

/** Co smí dělat praktikant (společné nebo osobní heslo): vidět, upravovat podrobnosti, přesouvat, plnit a komentovat úkoly. Řešitele, viditelnost ani lidi ne. */
const PRAKTIKANT_ACTIONS = ['state', 'task_update', 'task_move', 'task_complete', 'comments', 'comment_add', 'comment_delete', 'prefs_set', 'intro_done', 'sub_add', 'sub_update', 'sub_delete', 'sub_move', 'photo', 'photo_add', 'photo_delete'];

/** Akce jen pro superadmina (hlavní heslo): správa vedoucích a jejich pozdravů, hesla rolí a promazání dat. Vedoucí je nesmí. */
/** Import úkolů z CSV: nejvíc řádků najednou a nejvíc úkolů s oznámením o přiřazení. */
const IMPORT_MAX_ROWS = 1000;
const IMPORT_NOTIFY_MAX = 40;

const SUPER_ACTIONS = ['leaders', 'leader_save', 'leader_password', 'leader_delete', 'pa_list', 'pa_save', 'pa_password', 'pa_delete', 'praktikant_set', 'data_reset', 'super_info', 'super_save', 'gcal_save', 'gcal_off', 'gcal_sync', 'discord_info', 'discord_backup_now', 'discord_test_buttons', 'discord_check_endpoint'];

/** Co smí přihlášený, který si po obnově hesla ještě nezvolil nové: jen to nové heslo si nastavit (a vidět, že to má udělat). */
const MUST_CHANGE_ACTIONS = ['state', 'password_change'];

/**
 * Po odeslání odpovědi (uživatel nečeká) proběhne kontrola smrtolajn a odešlou se čekající zprávy na Discord.
 * Spouští se po každé změně a po přihlášení – stejné kolečko jako v cron.php, jen s odstupem
 * `auto_cron_gap` sekund mezi kontrolami (výchozí 60), aby časté úpravy zbytečně nezatěžovaly server.
 */
/** Vše pro okno „Kalendář“: odběry (ICS), společný kalendář red flag a propojení s vlastním Google účtem. */
function cal_pack(array $who, bool $isSuper): array
{
    $flash = $_SESSION['gme_flash'] ?? null;
    unset($_SESSION['gme_flash']);
    return cal_info_for($who) + ['shared' => gcal_status($isSuper), 'me' => gme_status(cal_account_key($who)) + ['flash' => $flash]];
}

function after_response_work(): void
{
    if (!defined('FLUSH_OUTBOX')) {
        define('FLUSH_OUTBOX', true);
    }
    if (cfg('auto_cron', true)) {
        define('AUTO_CRON', true);
    }
}

register_shutdown_function(function () {
    if (!defined('FLUSH_OUTBOX')) {
        return;
    }
    ignore_user_abort(true);
    @set_time_limit(90);
    // Session se musí zapsat a odemknout DŘÍV, než se odpověď pustí ven: jinak by další požadavek
    // téhož uživatele (nebo hned po přihlášení) čekal na odesílání zpráv, nebo viděl prázdnou session.
    if (session_status() === PHP_SESSION_ACTIVE) {
        session_write_close();
    }
    if (function_exists('fastcgi_finish_request')) {
        fastcgi_finish_request();
    } elseif (function_exists('litespeed_finish_request')) {
        litespeed_finish_request();
    } else {
        while (ob_get_level() > 0) {
            @ob_end_flush();
        }
        @flush();
    }
    try {
        $r = defined('AUTO_CRON') ? cron_cycle(false, (int) cfg('auto_cron_gap', 60)) : null;
        if ($r === null) {
            flush_outbox(40);   // bez kontroly smrtolajn, nebo jiné kolečko právě běží – frontu pošleme každopádně
            if (defined('AUTO_CRON')) {
                gcal_sync();    // změna úkolu se do společného kalendáře dostane i tehdy, když jiné kolečko právě běží
                gme_sync_all(); // a do osobních Google kalendářů taky
            }
        }
    } catch (Throwable $e) {
        error_log('ukolnicek cron/outbox: ' . $e->getMessage());
    }
});

function check_password(string $given): bool
{
    $ov = super_password_hash();
    if ($ov !== '') {   // hlavní heslo změněné v aplikaci: heslo z config.php už neplatí
        return $given !== '' && password_verify($given, $ov);
    }
    $conf = (string) cfg('password', '');
    if ($conf === '') {
        return false;
    }
    if (preg_match('/^\$(2y|argon2i|argon2id)\$/', $conf)) {
        return password_verify($given, $conf);
    }
    return hash_equals($conf, $given);
}

$action = (string) ($_GET['action'] ?? '');
$method = $_SERVER['REQUEST_METHOD'];
$in     = [];
if ($method === 'POST') {
    $raw = file_get_contents('php://input');
    $in  = json_decode($raw ?: '[]', true);
    if (!is_array($in)) {
        fail('Neplatná data.');
    }
}

if (empty($_SESSION['csrf'])) {
    $_SESSION['csrf'] = bin2hex(random_bytes(16));
}

/* ---- Přihlášení ---- */
if ($action === 'login') {
    if ($method !== 'POST') {
        fail('Metoda není povolena.', 405);
    }
    if (login_throttled()) {
        fail('Příliš mnoho nesprávných pokusů. Zkus to za pár minut.', 429);
    }
    // Čtyři pole na jedné obrazovce: hlavní heslo (superadmin), osobní heslo vedoucího, heslo pro praktikanty a heslo k projektu
    // (jedna kategorie). Vyplněné pole musí být správné; když je správných víc, platí první v pořadí
    // superadmin → vedoucí → praktikant → projekt.
    $pwAdmin = (string) ($in['password'] ?? '');
    $pwLead  = (string) ($in['leader_password'] ?? '');
    $pwPrak  = (string) ($in['praktikant_password'] ?? '');
    $pwProj  = (string) ($in['project_password'] ?? '');
    if ($pwAdmin === '' && $pwLead === '' && $pwPrak === '' && $pwProj === '') {
        fail('Zadej heslo.', 400);
    }
    try {
        super_recovery_check();
    } catch (Throwable $e) {
        error_log('ukolnicek recovery: ' . $e->getMessage());
    }
    $adminOk    = $pwAdmin !== '' && check_password($pwAdmin);
    $adminReset = !$adminOk && $pwAdmin !== '' && super_reset_valid($pwAdmin);   // jednorázové heslo z obnovy
    $adminOk    = $adminOk || $adminReset;
    $lead    = null;
    if ($pwLead !== '') {
        try {
            $lead = leader_for_password($pwLead);
        } catch (Throwable $e) {
            error_log('ukolnicek login: ' . $e->getMessage());
            fail('Chyba serveru, zkus to prosím znovu.', 500);
        }
    }
    $prakPw  = praktikant_password();
    $prakAcc = null;   // osobní účet praktikanta (null = společné heslo)
    $prakOk  = $pwPrak !== '' && $prakPw !== '' && hash_equals($prakPw, $pwPrak);
    if ($pwPrak !== '' && !$prakOk) {
        try {
            $prakAcc = prak_account_for_password($pwPrak);
        } catch (Throwable $e) {
            error_log('ukolnicek login: ' . $e->getMessage());
            fail('Chyba serveru, zkus to prosím znovu.', 500);
        }
        $prakOk = $prakAcc !== null;
    }
    $pc      = null;
    if ($pwProj !== '') {
        try {
            $pc = category_for_project_password($pwProj);
        } catch (Throwable $e) {
            error_log('ukolnicek login: ' . $e->getMessage());
            fail('Chyba serveru, zkus to prosím znovu.', 500);
        }
    }
    $bad = [];
    if ($pwAdmin !== '' && !$adminOk) {
        $bad[] = 'password';
    }
    if ($pwLead !== '' && !$lead) {
        $bad[] = 'leader_password';
    }
    if ($pwPrak !== '' && !$prakOk) {
        $bad[] = 'praktikant_password';
    }
    if ($pwProj !== '' && !$pc) {
        $bad[] = 'project_password';
    }
    if ($bad) {
        foreach ($bad as $_) {
            login_failed();   // každé špatné heslo se počítá zvlášť, ať vyplnění víc polí nezrychlí hádání
        }
        sleep(1);
        $one = ['password' => 'Špatné heslo.', 'leader_password' => 'Špatné osobní heslo vedoucího.', 'praktikant_password' => 'Špatné heslo pro praktikanty.', 'project_password' => 'Špatné heslo k projektu.'];
        $nm  = ['password' => 'hlavní', 'leader_password' => 'vedoucího', 'praktikant_password' => 'pro praktikanty', 'project_password' => 'k projektu'];
        $msg = count($bad) === 1 ? $one[$bad[0]] : 'Špatná hesla: ' . implode(', ', array_map(fn($k) => $nm[$k], $bad)) . '.';
        out(['error' => $msg, 'fields' => $bad], 401);
    }
    session_regenerate_id(true);
    $extra = [];
    $mustChange = false;
    if ($adminOk) {
        $_SESSION = [
            'auth' => true,
            'role' => 'admin',          // bez 'leader' = superadmin
            'sv'   => super_pw_ver(),   // změna hesla superadmina starou relaci odhlásí
            'csrf' => bin2hex(random_bytes(16)),
        ];
        $role = 'admin';
        if ($adminReset) {              // jednorázové heslo se použije jen jednou a vynutí zvolení nového
            $mustChange = true;
            meta_set('super_reset_hash', '');
            meta_set('super_reset_expires', '0');
            $_SESSION['must_change'] = true;
        }
    } elseif ($lead) {
        $_SESSION = [
            'auth'   => true,
            'role'   => 'admin',
            'leader' => (int) $lead['id'],
            'lv'     => (string) $lead['pw_ver'],   // změna nebo zrušení hesla starou relaci odhlásí
            'csrf'   => bin2hex(random_bytes(16)),
        ];
        $role = 'admin';
        if (!empty($lead['via_reset'])) {   // jednorázové heslo z obnovy: použije se jen jednou a vynutí zvolení nového
            $mustChange = true;
            $_SESSION['must_change'] = true;
            db()->prepare("UPDATE leaders SET reset_hash = '', reset_expires = 0 WHERE id = ?")->execute([(int) $lead['id']]);
        }
        db()->prepare('UPDATE leaders SET last_login_at = ? WHERE id = ?')->execute([now_iso(), (int) $lead['id']]);
        $extra = ['leader' => ['name' => $lead['name'], 'greeting' => leader_greeting_text($lead)]];
    } elseif ($prakOk) {
        $_SESSION = [
            'auth' => true,
            'role' => 'praktikant',
            'csrf' => bin2hex(random_bytes(16)),
        ];
        if ($prakAcc) {   // osobní účet: změna nebo zrušení jeho hesla starou relaci odhlásí
            $_SESSION['pa'] = (int) $prakAcc['id'];
            $_SESSION['pv'] = (string) $prakAcc['pw_ver'];
            db()->prepare('UPDATE prak_accounts SET last_login_at = ? WHERE id = ?')->execute([now_iso(), (int) $prakAcc['id']]);
            $extra = ['name' => $prakAcc['name']];
        } else {   // společné heslo: změna nebo zrušení hesla starou relaci odhlásí
            $_SESSION['pa']  = 0;
            $_SESSION['pfp'] = hash('sha256', $prakPw);
        }
        $role = 'praktikant';
    } else {
        $_SESSION = [
            'auth' => true,
            'role' => 'project',
            'cat'  => (int) $pc['id'],
            'pfp'  => hash('sha256', (string) $pc['project_password']),   // změna hesla starou relaci odhlásí
            'csrf' => bin2hex(random_bytes(16)),
        ];
        $role = 'project';
    }
    login_ok();
    after_response_work();   // přihlášení = kontrola smrtolajn
    out(['ok' => true, 'csrf' => $_SESSION['csrf'], 'role' => $role, 'must_change' => $mustChange] + $extra);
}
/* ---- Zapomenuté heslo: nové jednorázové heslo do soukromé zprávy na Discordu ---- */
if ($action === 'password_reset_request') {
    if ($method !== 'POST') {
        fail('Metoda není povolena.', 405);
    }
    if (login_throttled()) {
        fail('Příliš mnoho pokusů. Zkus to za pár minut.', 429);
    }
    login_failed();   // každá žádost se počítá do stejného limitu jako špatné heslo (ať se nedá zneužít ke spamování zpráv)
    try {
        password_reset_request((string) ($in['who'] ?? ''));
        if (!defined('FLUSH_OUTBOX')) {
            define('FLUSH_OUTBOX', true);   // jen odeslání fronty, bez kontroly smrtolajn
        }
    } catch (Throwable $e) {
        error_log('ukolnicek obnova hesla: ' . $e->getMessage());
    }
    // Odpověď je pokaždé stejná, ať účet existuje, nebo ne.
    out(['ok' => true, 'message' => 'Když takový účet existuje a má vyplněné Discord ID, poslali jsme na něj zprávu s jednorázovým heslem. Platí hodinu.']);
}
if ($action === 'logout') {
    $_SESSION = [];
    session_destroy();
    out(['ok' => true]);
}

if ($action === 'ping') {   // zkouška spojení pro offline režim: nic nečte z databáze
    header('Cache-Control: no-store');
    // Přihlášenému se vrací i bezpečnostní token, ať offline fronta po obnově spojení ví, čím změny podepsat.
    out(['ok' => true, 'auth' => !empty($_SESSION['auth'])] + (!empty($_SESSION['auth']) ? ['csrf' => (string) ($_SESSION['csrf'] ?? '')] : []));
}

if (empty($_SESSION['auth'])) {
    fail('Nejsi přihlášen.', 401);
}
if ($method === 'POST') {
    $sent = (string) ($_SERVER['HTTP_X_CSRF'] ?? '');
    if (!hash_equals((string) $_SESSION['csrf'], $sent)) {
        fail('Neplatný bezpečnostní token, obnov stránku.', 403);
    }
}

// Kontrola smrtolajn + odeslání zpráv po KAŽDÉ změně (jakýkoli zápis) a při otevření úkolníčku
// (první načtení stránky posílá ?open=1; pravidelné obnovování po 20 s ne).
if (($method === 'POST' && $action !== 'discord_test' && $action !== 'prefs_set' && $action !== 'intro_done') || ($action === 'state' && isset($_GET['open']))) {
    after_response_work();
}

try {
    $pdo = db();
    $ids = fn($v) => array_values(array_filter(array_map('intval', (array) $v)));

    // Role: správce (hlavní heslo; relace z doby před touto funkcí také) × heslo k projektu (jedna kategorie)
    // × praktikant (heslo pro praktikanty: kategorie a úkoly, které správce zpřístupnil).
    $role      = (string) ($_SESSION['role'] ?? 'admin');
    $isProject = $role === 'project';
    $isPrak    = $role === 'praktikant';
    $pcat      = 0;
    $leader    = null;   // vedoucí s osobním heslem (správcovská práva kromě věcí jen pro superadmina)
    $prakAccId = 0;      // osobní účet praktikanta (0 = společné heslo)
    $prakAcc   = null;
    $mustChange = !empty($_SESSION['must_change']);
    if ($role === 'admin' && !empty($_SESSION['leader'])) {
        $leader = get_leader((int) $_SESSION['leader']);
        if (!$leader || ($leader['password_hash'] === '' && !$mustChange) || !hash_equals((string) $leader['pw_ver'], (string) ($_SESSION['lv'] ?? ''))) {
            $_SESSION = [];
            session_destroy();
            fail('Osobní heslo vedoucího se změnilo nebo bylo zrušeno, přihlas se znovu.', 401);
        }
    }
    $isSuper = $role === 'admin' && $leader === null;
    if ($isSuper && !hash_equals(super_pw_ver(), (string) ($_SESSION['sv'] ?? ''))) {
        $_SESSION = [];
        session_destroy();
        fail('Hlavní heslo se změnilo, přihlas se znovu.', 401);
    }
    if ($role === 'admin' && !$isSuper && in_array($action, SUPER_ACTIONS, true)) {
        fail('Tohle smí jen superadmin (hlavní heslo).', 403);
    }
    if ($mustChange && !in_array($action, MUST_CHANGE_ACTIONS, true)) {
        out(['error' => 'Nejdřív si zvol nové heslo.', 'must_change' => true], 403);
    }
    if ($isPrak) {
        $prakAccId = (int) ($_SESSION['pa'] ?? 0);
        if ($prakAccId > 0) {
            $prakAcc = get_prak_account($prakAccId);
            if (!$prakAcc || $prakAcc['password_hash'] === '' || !hash_equals((string) $prakAcc['pw_ver'], (string) ($_SESSION['pv'] ?? ''))) {
                $_SESSION = [];
                session_destroy();
                fail('Tvé osobní heslo praktikanta se změnilo nebo bylo zrušeno, přihlas se znovu.', 401);
            }
        } else {
            $pk = praktikant_password();
            if ($pk === '' || !hash_equals(hash('sha256', $pk), (string) ($_SESSION['pfp'] ?? ''))) {
                $_SESSION = [];
                session_destroy();
                fail('Heslo pro praktikanty se změnilo nebo bylo zrušeno, přihlas se znovu.', 401);
            }
        }
        if (!in_array($action, PRAKTIKANT_ACTIONS, true)) {
            fail('Tohle smí jen správce (hlavní heslo).', 403);
        }
    }
    if ($isProject) {
        $pc = get_category((int) ($_SESSION['cat'] ?? 0));
        if (!$pc || (string) $pc['project_password'] === ''
            || !hash_equals(hash('sha256', (string) $pc['project_password']), (string) ($_SESSION['pfp'] ?? ''))) {
            $_SESSION = [];
            session_destroy();
            fail('Heslo k projektu se změnilo nebo bylo zrušeno, přihlas se znovu.', 401);
        }
        $pcat = (int) $pc['id'];
        if (!in_array($action, PROJECT_ACTIONS, true)) {
            fail('Tohle smí jen správce (hlavní heslo).', 403);
        }
    }

    // Kdo je přihlášený (autor komentářů, klíč zapamatovaného zobrazení, údaje pro rozhraní).
    if ($isProject) {
        $who = ['kind' => 'project', 'ref' => $pcat, 'person_id' => null, 'name' => 'Projekt „' . $pc['name'] . '“'];
    } elseif ($isPrak) {
        $who = ['kind' => 'prak', 'ref' => $prakAccId, 'person_id' => null, 'name' => $prakAcc ? $prakAcc['name'] : 'Praktikant'];
    } elseif ($leader) {
        $who = ['kind' => 'leader', 'ref' => (int) $leader['id'], 'person_id' => (int) $leader['person_id'], 'name' => $leader['name']];
    } else {
        $sp  = super_person_id();   // superadmin, který si zvolil „svého“ člověka, smí být zmíněn jako on
        $who = ['kind' => 'super', 'ref' => 0, 'person_id' => $sp > 0 ? $sp : null, 'name' => 'Superadmin'];
    }
    $who['must_change'] = $mustChange;
    $who['first_login'] = intro_pending((string) $who['kind'], (int) $who['ref']);   // true = zeptat se „Kdo jsi?“, null = rozhodne prohlížeč
    $who['intro_log']   = intro_log_file() !== '';   // zapisuje se odpověď do souboru? (podle toho se pod otázkou píše, co se s odpovědí stane)
    $account = $who['kind'] === 'super' ? 'super' : $who['kind'] . ':' . $who['ref'];
    set_actor((string) $who['kind'], (string) $who['name']);   // autor řádků v historii úkolu
    set_change_source_from_request();                           // odkud změna přišla (aplikace / offline fronta + zařízení), do historie a zpráv
    // Offline fronta posílá ke každé změně vlastní ID. Co už proběhlo, se nezopakuje, klient dostane původní odpověď.
    if ($method === 'POST' && preg_match('/^[A-Za-z0-9_-]{8,64}$/', (string) ($_SERVER['HTTP_X_OP_ID'] ?? ''))) {
        $opId = (string) $_SERVER['HTTP_X_OP_ID'];
        $prev = op_claim($opId, $account, $action);
        if ($prev !== null) {
            header('X-Op-Replayed: 1');
            http_response_code($prev[0]);
            echo json_encode($prev[1], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            exit;
        }
        $GLOBALS['ZMRT_OP'] = $opId;
    }
    // Smí tahle role vidět úkol? (omezené role jen své viditelné úkoly)
    $canSee = fn($t) => $t && !($isProject && !project_can_see($t, $pcat)) && !($isPrak && !praktikant_can_see($t));

    switch ($action) {

        case 'state':
            if ($mustChange) {   // po obnově hesla zatím nic neukazujeme, jen že je potřeba zvolit nové heslo
                out(['ok' => true, 'role' => 'admin', 'must_change' => true, 'csrf' => $_SESSION['csrf'], 'me' => $who, 'categories' => [], 'tasks' => [],
                    'people' => [], 'trash' => null, 'done_total' => 0, 'discord' => ['dm' => false, 'channel' => false], 'praktikant_password' => null,
                    'praktikant_on' => false, 'prefs' => null, 'mentions' => null, 'project_solved' => false,
                    'title' => (string) cfg('app_title', 'Úkolníček'), 'today' => (new DateTimeImmutable('today', tz()))->format('Y-m-d')]);
            }
            $s         = fetch_state($isProject ? $pcat : null, $isPrak, $who, $account);
            $s['csrf'] = $_SESSION['csrf'];
            out($s);

        /* ---------------- Úkoly ---------------- */
        case 'task_create':
            $title = clean_text($in['title'] ?? '', 300);
            $catId = (int) ($in['category_id'] ?? 0);
            if ($title === '') {
                fail('Úkol potřebuje název.');
            }
            $newCat = get_category($catId);
            if (!$newCat) {
                fail('Kategorie neexistuje.');
            }
            if ((int) ($newCat['solved'] ?? 0) === 1) {
                fail('Kategorie „' . $newCat['name'] . '“ je označená jako vyřešená, nový úkol do ní nejde přidat. Nejdřív ji vrať mezi nevyřešené.');
            }
            $due = $in['due_date'] ?? null;
            if ($due !== null && $due !== '' && !valid_date($due)) {
                fail('Neplatné datum.');
            }
            $due      = $due ?: null;
            $dueTime  = parse_due_time($in['due_time'] ?? null);
            if ($dueTime === false) {
                fail('Čas smrtolajny musí být ve tvaru HH:MM (třeba 18:30).');
            }
            if ($due === null) {
                $dueTime = null;   // čas bez data nedává smysl
            }
            $assignee = !empty($in['assignee_id']) && get_person((int) $in['assignee_id']) ? (int) $in['assignee_id'] : null;
            if ($bad = assign_error(array_merge([$assignee], $ids($in['helpers'] ?? [])), [], $catId)) {
                fail($bad);   // kdo se zrovna nenabízí (nebo je jen pro jinou kategorii), nový úkol dostat nesmí
            }
            $now      = now_iso();
            $links    = [];
            if (!empty($in['links'])) {
                [$links, $linkErr] = clean_links($in['links']);
                if ($linkErr !== null) {
                    fail($linkErr);
                }
            }
            [$rEvery, $rUnit, $rErr] = clean_recur($in['recur_every'] ?? 0, $in['recur_unit'] ?? '');
            if ($rErr !== null) {
                fail($rErr);
            }
            if ($rEvery > 0 && $due === null) {
                fail('Opakování potřebuje smrtolajnu.');
            }
            // Šablona s „dnem v měsíci“ 29.–31.: řada se počítá od data, které ten den opravdu má (jinak by po krátkém měsíci zůstala na 28.)
            $rAnchor = $rEvery > 0 ? $due : null;
            if ($rEvery > 0 && !empty($in['recur_day'])) {
                $rAnchor = recur_anchor_for_day((string) $due, $rEvery, $rUnit, (int) $in['recur_day']);
            }

            $pdo->beginTransaction();
            $pdo->prepare(
                'INSERT INTO tasks (category_id, title, description, assignee_id, due_date, due_time, position, created_at, updated_at,
                    in_progress, red_flag, recur_every, recur_unit, recur_anchor)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            )->execute([$catId, $title, clean_text($in['description'] ?? '', 5000), $assignee, $due, $dueTime, next_task_position($catId), $now, $now,
                !empty($in['in_progress']) ? 1 : 0, !empty($in['red_flag']) ? 1 : 0, $rEvery, $rUnit, $rAnchor]);
            $taskId = (int) $pdo->lastInsertId();
            due_alert_arm($taskId);
            $helpers = set_helpers($taskId, $ids($in['helpers'] ?? []), $assignee);
            set_links($taskId, $links);
            if (!empty($in['subs']) && is_array($in['subs'])) {
                add_subtasks($taskId, $in['subs']);
            }
            if (!empty($in['event_id']) && !$isProject && !$isPrak && get_event((int) $in['event_id'])) {
                $pdo->prepare('UPDATE tasks SET event_id = ? WHERE id = ?')->execute([(int) $in['event_id'], $taskId]);
            }
            if (!empty($in['before_id'])) {
                place_task($taskId, $catId, (int) $in['before_id']);
            }
            $pdo->commit();
            task_log($taskId, 'created', !empty($in['from_template']) ? 'úkol založen ze šablony ' . log_q((string) $in['from_template']) : 'úkol založen');

            $task = get_task($taskId);
            $new  = array_values(array_filter(array_merge([$assignee], $helpers)));
            // Kolo 16: čerstvě založený úkol se 30 minut (new_task_hold_min) neoznamuje a nehlásí se jeho úpravy: člověk ho zrovna vyplňuje.
            // Pak odejde jedno oznámení s konečnými údaji (run_held_notices). Úkol ze šablony je hotový celý, ten se oznamuje hned.
            $noDmCreator = !empty($who['person_id']) ? [(int) $who['person_id']] : [];
            $held = new_task_hold_min() > 0 && empty($in['from_template']);
            if ($held) {
                hold_new_task($taskId, $noDmCreator);
            }
            if ($new) {
                // Kdo úkol zakládá a sám se k němu označí (hlavní pachatel nebo spolupachatel), o tom soukromou zprávu nedostane. Kanál se oznámí.
                if (!$held) {
                    notify_assigned($task, $new, $noDmCreator);
                }
                cover_reminders($task);
            }
            // Hlášky pro člověka, který úkol zakládá: „Je deset hodin?!“ a první přiřazení hlavního řešitele v kategorii.
            out(['ok' => true, 'id' => $taskId, 'ten' => ten_oclock(), 'first_assign' => $assignee !== null && claim_first_assign($catId)]);

        case 'task_import':
            // Kolo 14: jednorázový import úkolů z CSV do jedné kategorie. Soubor přečte a namapuje prohlížeč (průvodce v assets/import.js: sloupce,
            // jména lidí, náhled); tady se jen bezpečně založí. Bez oznámení (pokud o ně není výslovně požádáno) a s „zakrytými“ připomínkami,
            // aby stovka úkolů s prošlými smrtolajnami nezahltila kanál na Discordu.
            $catId = (int) ($in['category_id'] ?? 0);
            $icat  = get_category($catId);
            if (!$icat) {
                fail('Kategorie neexistuje.');
            }
            if ((int) ($icat['solved'] ?? 0) === 1) {
                fail('Kategorie „' . $icat['name'] . '“ je označená jako vyřešená, úkoly do ní importovat nejde. Nejdřív ji vrať mezi nevyřešené.');
            }
            $irows = $in['rows'] ?? null;
            if (!is_array($irows) || !$irows) {
                fail('V souboru není žádný úkol k importu.');
            }
            if (count($irows) > IMPORT_MAX_ROWS) {
                fail('Najednou jde naimportovat nejvýš ' . IMPORT_MAX_ROWS . ' úkolů. Rozděl soubor na víc částí.');
            }
            $evId = !empty($in['event_id']) ? (int) $in['event_id'] : 0;
            if ($evId && !get_event($evId)) {
                fail('Akce neexistuje.');
            }
            $skipDup  = !empty($in['skip_duplicates']);
            $dropPast = !empty($in['drop_past']);
            $notifyIn = !empty($in['notify']);
            $srcName  = clean_text($in['source'] ?? '', 80);
            if ($notifyIn) {
                $withPeople = 0;
                foreach ($irows as $r) {
                    if (is_array($r) && empty($r['done']) && (!empty($r['assignee_id']) || !empty($r['helpers']))) {   // hotové úkoly se neoznamují
                        $withPeople++;
                    }
                }
                if ($withPeople > IMPORT_NOTIFY_MAX) {
                    fail('Oznámení o přiřazení se při importu posílají nejvýš u ' . IMPORT_NOTIFY_MAX . ' úkolů najednou (tady jich je ' . $withPeople . '). Vypni „Poslat pachatelům oznámení“, nebo soubor rozděl.');
                }
            }
            $norm = fn($s) => mb_strtolower(trim((string) preg_replace('/\s+/u', ' ', (string) $s)));
            $have = [];
            $st   = $pdo->prepare('SELECT title FROM tasks WHERE category_id = ? AND deleted_at IS NULL');
            $st->execute([$catId]);
            foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $tt) {
                $have[$norm($tt)] = true;
            }
            $okPerson = [];
            $personOk = function (int $pid) use (&$okPerson, $catId): bool {
                if (!isset($okPerson[$pid])) {
                    $okPerson[$pid] = $pid > 0 && get_person($pid) !== null && assign_error([$pid], [], $catId) === null;
                }
                return $okPerson[$pid];
            };
            // U hotových (zpětně vložených) úkolů se smí uvést i člověk, který se už „nenabízí“ (třeba odešel z oddílu): do historie patří.
            $okPersonDone = [];
            $personOkDone = function (int $pid) use (&$okPersonDone, $catId): bool {
                if (!isset($okPersonDone[$pid])) {
                    $pp = $pid > 0 ? get_person($pid) : null;
                    $okPersonDone[$pid] = $pp !== null && ($pp['category_id'] === null || (int) $pp['category_id'] === $catId);
                }
                return $okPersonDone[$pid];
            };
            $skipEmpty = $skipDupN = $pastN = $peopleN = $doneN = $doneNoDue = $doneClamped = 0;
            $created   = [];
            $createdDone = [];
            $pdo->beginTransaction();
            try {
                $pos = next_task_position($catId);
                $ins  = $pdo->prepare('INSERT INTO tasks (category_id, title, description, assignee_id, due_date, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
                $insD = $pdo->prepare('INSERT INTO tasks (category_id, title, description, assignee_id, due_date, position, created_at, updated_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
                $now  = now_iso();
                foreach ($irows as $r) {
                    if (!is_array($r)) {
                        $skipEmpty++;
                        continue;
                    }
                    $title = clean_text($r['title'] ?? '', 300);
                    if ($title === '') {
                        $skipEmpty++;
                        continue;
                    }
                    $key = $norm($title);
                    if ($skipDup && isset($have[$key])) {
                        $skipDupN++;
                        continue;
                    }
                    $have[$key] = true;
                    $desc = clean_text($r['description'] ?? '', 5000);
                    $due  = $r['due_date'] ?? null;
                    if (!is_string($due) || !valid_date($due)) {
                        $due = null;
                    }
                    $isDone = !empty($r['done']);
                    if ($isDone) {
                        // Hotový úkol: splněno v den smrtolajny (poledne, ať datum nikam neuteče). Smrtolajna v budoucnosti nebo žádná = dnes
                        // (splnit jde jen zpětně). Smrtolajna u úkolu zůstává, takže statistika „včas / po smrtolajně“ dává smysl.
                        $doneAt = $now;
                        if ($due === null) {
                            $doneNoDue++;
                        } else {
                            $cand = $due . ' 12:00:00';
                            if ($cand > $now) {
                                $doneClamped++;
                            } else {
                                $doneAt = $cand;
                            }
                        }
                    } elseif ($due !== null && $dropPast && days_until($due) < 0) {
                        $desc = trim($desc . "\n\nPůvodní termín z importu: " . (new DateTimeImmutable($due))->format('d. m. Y'));
                        $due  = null;
                        $pastN++;
                    }
                    $okFn     = $isDone ? $personOkDone : $personOk;
                    $assignee = (int) ($r['assignee_id'] ?? 0);
                    if ($assignee > 0 && !$okFn($assignee)) {
                        $assignee = 0;
                        $peopleN++;
                    }
                    $helpers = [];
                    foreach ($ids($r['helpers'] ?? []) as $h) {
                        if ($h === $assignee) {
                            continue;
                        }
                        if ($okFn($h)) {
                            $helpers[] = $h;
                        } else {
                            $peopleN++;
                        }
                    }
                    if ($isDone) {
                        $ins2 = $doneAt < $now ? $doneAt : $now;   // „vznikl“ nejpozději v den splnění (statistika vzniku úkolů nesmí vyjít po splnění)
                        $insD->execute([$catId, $title, mb_substr($desc, 0, 5000), $assignee ?: null, $due, $pos, $ins2, $now, $doneAt]);
                    } else {
                        $ins->execute([$catId, $title, mb_substr($desc, 0, 5000), $assignee ?: null, $due, $pos, $now, $now]);
                    }
                    $pos += 1;
                    $tid = (int) $pdo->lastInsertId();
                    if (!$isDone) {
                        due_alert_arm($tid);
                    }
                    if ($helpers) {
                        set_helpers($tid, $helpers, $assignee ?: null);
                    }
                    if ($evId) {
                        $pdo->prepare('UPDATE tasks SET event_id = ? WHERE id = ?')->execute([$evId, $tid]);
                    }
                    $srcTxt = $srcName !== '' ? ' (' . $srcName . ')' : '';
                    if ($isDone) {
                        task_log($tid, 'created', 'úkol založen importem z CSV' . $srcTxt . ', rovnou jako hotový');
                        task_log($tid, 'done', 'splněno importem z CSV: datum splnění ' . (new DateTimeImmutable($doneAt))->format('d. m. Y') . ($due !== null && $doneAt !== $now ? ' = smrtolajna' : ' (bez smrtolajny nebo smrtolajna v budoucnosti = den importu)'));
                        // Do statistik se započítá, ale bez oslav a bez zpráv: historie, ne novinka. Milníky, které se tím překročí, se zapíšou jako „už oslavené“.
                        count_completion($tid);
                        $createdDone[$tid] = true;
                        $doneN++;
                    } else {
                        task_log($tid, 'created', 'úkol založen importem z CSV' . $srcTxt);
                    }
                    $created[] = $tid;
                }
                $pdo->commit();
            } catch (Throwable $e) {
                if ($pdo->inTransaction()) {
                    $pdo->rollBack();
                }
                throw $e;
            }
            foreach ($created as $tid) {
                if (isset($createdDone[$tid])) {
                    continue;   // hotové úkoly nemají co připomínat ani oznamovat
                }
                $task = get_task($tid);
                if (!$task) {
                    continue;
                }
                cover_reminders($task);   // už prošlé / hned nadcházející připomínky se jen označí jako odeslané (nic se nerozešle)
                if ($notifyIn) {
                    $new = array_values(array_filter(array_merge([$task['assignee_id']], (array) $task['helpers'])));
                    if ($new) {
                        notify_assigned($task, $new, !empty($who['person_id']) ? [(int) $who['person_id']] : []);   // kdo import dělá, sám sobě zprávu nedostane
                    }
                }
            }
            out(['ok' => true, 'created' => count($created), 'ids' => $created, 'skipped_empty' => $skipEmpty, 'skipped_duplicates' => $skipDupN,
                'past_dropped' => $pastN, 'people_dropped' => $peopleN, 'done' => $doneN, 'done_without_due' => $doneNoDue, 'done_clamped' => $doneClamped]);

        case 'task_import_undo':
            // Vrácení právě provedeného importu: úkoly se přesunou do koše („Smazané“) a jdou odtamtud obnovit. Úkoly, které se mezitím splnily
            // ručně, se nechávají; úkoly vložené rovnou jako hotové se z koše vrací i ze statistik (po obnovení z koše se započítají znovu).
            $uids = array_slice($ids($in['ids'] ?? []), 0, IMPORT_MAX_ROWS);
            if (!$uids) {
                fail('Není co vracet.');
            }
            $n   = 0;
            $now = now_iso();
            $pdo->beginTransaction();
            foreach ($uids as $uid) {
                $tk = get_task($uid);
                if (!$tk) {
                    continue;
                }
                if ($tk['completed_at'] !== null) {
                    $lastDone = $pdo->prepare("SELECT detail FROM task_log WHERE task_id = ? AND kind IN ('done', 'reopen') ORDER BY id DESC LIMIT 1");
                    $lastDone->execute([$uid]);
                    $ld = (string) $lastDone->fetchColumn();
                    if (strpos($ld, 'splněno importem z CSV') !== 0) {
                        continue;   // splnil ho už někdo ručně
                    }
                    uncount_completion($uid);
                }
                $pdo->prepare('UPDATE tasks SET deleted_at = ?, deleted_by_cat = 0, shared = 0, praktikant_shared = 0, updated_at = ? WHERE id = ?')->execute([$now, $now, $uid]);
                task_log($uid, 'deleted', 'smazáno do koše (vrácení importu)');
                $n++;
            }
            $pdo->commit();
            out(['ok' => true, 'undone' => $n]);

        case 'task_update':
            $id   = (int) ($in['id'] ?? 0);
            $task = get_task($id);
            if (!$task || ($isProject && !project_can_see($task, $pcat)) || ($isPrak && !praktikant_can_see($task))) {
                fail('Úkol neexistuje.', 404);
            }
            // Změna z offline fronty: když úkol mezitím upravil někdo jiný, uplatní se i tak (poslední zápis vyhrává), ale klient se to dozví.
            $conflict = isset($in['_base_at']) ? task_foreign_change($id, (string) $in['_base_at'], (string) $who['kind'], (string) $who['name']) : null;
            if (($isProject || $isPrak) && (array_key_exists('category_id', $in) || array_key_exists('shared', $in) || array_key_exists('praktikant_shared', $in))) {
                fail('Kategorii a viditelnost úkolu mění jen správce.', 403);
            }
            if ($isPrak && (array_key_exists('assignee_id', $in) || array_key_exists('helpers', $in))) {
                fail('Řešitele úkolu mění jen správce.', 403);
            }
            $set  = [];
            $args = [];

            if (array_key_exists('title', $in)) {
                $t = clean_text($in['title'], 300);
                if ($t === '') {
                    fail('Úkol potřebuje název.');
                }
                $set[] = 'title = ?';
                $args[] = $t;
            }
            if (array_key_exists('description', $in)) {
                $set[] = 'description = ?';
                $args[] = clean_text($in['description'], 5000);
            }
            $newDue = $task['due_date'];
            if (array_key_exists('due_date', $in)) {
                $d = $in['due_date'];
                if ($d !== null && $d !== '' && !valid_date($d)) {
                    fail('Neplatné datum.');
                }
                $newDue = $d ?: null;
                $set[]  = 'due_date = ?';
                $args[] = $newDue;
            }
            // Čas smrtolajny: nepovinný, patří jen k datu (bez data se ruší) a změna data ho nechává být.
            $newTime = ($task['due_time'] ?? '') !== '' ? (string) $task['due_time'] : null;
            if (array_key_exists('due_time', $in)) {
                $newTime = parse_due_time($in['due_time']);
                if ($newTime === false) {
                    fail('Čas smrtolajny musí být ve tvaru HH:MM (třeba 18:30).');
                }
            }
            if ($newDue === null) {
                $newTime = null;
            }
            $timeChanged = $newTime !== (($task['due_time'] ?? '') !== '' ? (string) $task['due_time'] : null);
            if ($timeChanged) {
                $set[]  = 'due_time = ?';
                $args[] = $newTime;
            }
            $newAssignee = $task['assignee_id'];
            if (array_key_exists('assignee_id', $in)) {
                $a = (int) $in['assignee_id'];
                $newAssignee = ($a && get_person($a)) ? $a : null;
                $set[]  = 'assignee_id = ?';
                $args[] = $newAssignee;
            }
            $targetCat  = (int) $task['category_id'];
            $catChanged = false;
            if (array_key_exists('category_id', $in)) {
                $c = (int) $in['category_id'];
                if (!get_category($c)) {
                    fail('Kategorie neexistuje.');
                }
                $catChanged = $c !== $targetCat;
                $targetCat  = $c;
                $set[]  = 'category_id = ?';
                $args[] = $c;
                $set[]  = 'position = ?';
                $args[] = next_task_position($c);
            }
            // Viditelnost pro heslo k projektu: jen v kategorii, která heslo má; po přesunu do jiné kategorie se vypne
            // (jinak by úkol mohl neúmyslně odkrýt cizímu heslu).
            $newShared = null;
            if (array_key_exists('shared', $in)) {
                $newShared = empty($in['shared']) ? 0 : 1;
            } elseif ($catChanged) {
                $newShared = 0;
            }
            if ($newShared === 1) {
                $tc = get_category($targetCat);
                if (!$tc || (string) $tc['project_password'] === '') {
                    fail('Kategorie nemá heslo k projektu, úkol nejde zpřístupnit.');
                }
                if ((string) ($tc['project_mode'] ?? 'marked') === 'all') {
                    $newShared = 0;   // celá kategorie je pro heslo k projektu viditelná, zvláštní označení u úkolu nic neznamená
                }
            }
            if ($newShared !== null) {
                $set[]  = 'shared = ?';
                $args[] = $newShared;
            }
            // Viditelnost pro praktikanta: stejně – po přesunu do jiné kategorie se vypne. Zapnout jde jen u kategorie
            // v režimu „jen vybrané úkoly“ a jen když je heslo pro praktikanty nastavené.
            $newPrak = null;
            if (array_key_exists('praktikant_shared', $in)) {
                $newPrak = empty($in['praktikant_shared']) ? 0 : 1;
            } elseif ($catChanged) {
                $newPrak = 0;
            }
            if ($newPrak === 1) {
                if (!praktikant_role_on()) {
                    fail('Heslo pro praktikanty není nastavené (v patičce „Přístupy“), úkol nejde zpřístupnit.');
                }
                $tc = get_category($targetCat);
                if (!$tc || (string) $tc['praktikant_mode'] === 'all') {
                    fail('Celá kategorie je praktikantům viditelná, u jednotlivého úkolu to nejde přepínat.');
                }
            }
            if ($newPrak !== null) {
                $set[]  = 'praktikant_shared = ?';
                $args[] = $newPrak;
            }
            // Stav „páchání dobra probíhá“ smí měnit každý, kdo úkol smí upravovat.
            $ipNew = null;
            if (array_key_exists('in_progress', $in)) {
                $ipNew = empty($in['in_progress']) ? 0 : 1;
                if ($ipNew === 1 && $task['completed_at'] !== null) {
                    fail('Splněný úkol nejde označit jako rozdělaný. Nejdřív ho vrať mezi nehotové.');
                }
                $set[]  = 'in_progress = ?';
                $args[] = $ipNew;
            }
            // Kolo 10: „čeká na někoho“ (s připomenutím). Od kola 12 jde s „páchání dobra probíhá“ dohromady: rozdělaný úkol může čekat na podklady.
            if (array_key_exists('waiting_for', $in) || array_key_exists('waiting_until', $in)) {
                $wfIn = array_key_exists('waiting_for', $in) ? $in['waiting_for'] : $task['waiting_for'];
                $wuIn = array_key_exists('waiting_until', $in) ? $in['waiting_until'] : null;
                [$wf, $wuNew, $werr] = clean_waiting($wfIn, $wuIn);
                if ($werr !== null) {
                    fail($werr);
                }
                $keepU = $task['waiting_until'] !== null && $task['waiting_until'] >= (new DateTimeImmutable('today', tz()))->format('Y-m-d') ? $task['waiting_until'] : null;   // prošlé datum se po změně textu neprotahuje
                $wu = array_key_exists('waiting_until', $in) ? $wuNew : ($wf === '' ? null : $keepU);
                if ($wf !== '' && $task['completed_at'] !== null) {
                    fail('Splněný úkol na nic nečeká. Nejdřív ho vrať mezi nehotové.');
                }
                if ($wf !== (string) $task['waiting_for'] || $wu !== $task['waiting_until']) {
                    $set[]  = 'waiting_for = ?';
                    $args[] = $wf;
                    $set[]  = 'waiting_until = ?';
                    $args[] = $wu;
                    $set[]  = 'waiting_notified = 0';
                }
            }
            // Akce, ke které úkol patří: jen vedoucí a superadmin.
            if (array_key_exists('event_id', $in)) {
                if ($isProject || $isPrak) {
                    fail('Akci k úkolu nastavují jen vedoucí a superadmin.', 403);
                }
                $eid = (int) $in['event_id'];
                if ($eid > 0 && !get_event($eid)) {
                    fail('Akce neexistuje.');
                }
                $newEid = $eid > 0 ? $eid : null;
                if ($newEid !== ($task['event_id'] === null ? null : (int) $task['event_id'])) {
                    $set[]  = 'event_id = ?';
                    $args[] = $newEid;
                    $set[]  = 'event_off = NULL';
                    $set[]  = 'event_retro = 0';
                }
            }
            // Red flag a opakování nastavují jen vedoucí a superadmin.
            if (array_key_exists('red_flag', $in)) {
                $rf = empty($in['red_flag']) ? 0 : 1;
                if ($isProject || $isPrak) {
                    if ($rf !== (int) $task['red_flag']) {
                        fail('Red flag nastavují jen vedoucí a superadmin.', 403);
                    }
                } else {
                    $set[]  = 'red_flag = ?';
                    $args[] = $rf;
                }
            }
            $newEvery = (int) $task['recur_every'];
            $newUnit  = (string) $task['recur_unit'];
            $recurTouched = false;
            if (array_key_exists('recur_every', $in) || array_key_exists('recur_unit', $in)) {
                [$re, $ru, $rerr] = clean_recur($in['recur_every'] ?? $newEvery, $in['recur_unit'] ?? $newUnit);
                if ($rerr !== null) {
                    fail($rerr);
                }
                if ($isProject || $isPrak) {
                    if ($re !== $newEvery || $ru !== $newUnit) {
                        fail('Opakování nastavují jen vedoucí a superadmin.', 403);
                    }
                } elseif ($re !== $newEvery || $ru !== $newUnit) {
                    $newEvery     = $re;
                    $newUnit      = $ru;
                    $recurTouched = true;
                    $set[]  = 'recur_every = ?';
                    $args[] = $newEvery;
                    $set[]  = 'recur_unit = ?';
                    $args[] = $newUnit;
                }
            }
            if ($newEvery > 0 && $newDue === null) {
                fail('Opakování potřebuje smrtolajnu. Nejdřív ji zadej, nebo opakování vypni.');
            }
            if ($newEvery > 0 && ($recurTouched || $newDue !== $task['due_date'])) {
                $set[]  = 'recur_anchor = ?';   // řada se počítá od nové smrtolajny
                $args[] = $newDue;
            } elseif ($newEvery === 0 && $recurTouched) {
                $set[] = 'recur_anchor = NULL';
            }
            // Kdo se zrovna nenabízí, smí zůstat tam, kde už byl, ale nově se přidat nesmí. Člověk jen pro jinou
            // kategorii se nepřidá vůbec. S heslem k projektu jde přidat jen lidi téhle kategorie.
            $already = array_values(array_filter(array_merge([$task['assignee_id']], $task['helpers'])));
            $wantedH = array_key_exists('helpers', $in) ? $ids($in['helpers']) : $task['helpers'];
            $wanted  = array_values(array_filter(array_merge([$newAssignee], $wantedH)));
            if ($bad = assign_error($wanted, $already, $targetCat, $isProject)) {
                fail($bad, $isProject ? 403 : 400);
            }
            if ($isProject) {
                // Lidi, které na úkol dal správce (vedení pro celý systém), z něj projektový přístup odebrat nemůže.
                foreach ($already as $pid) {
                    $pp = get_person((int) $pid);
                    if ($pp && $pp['category_id'] === null && !in_array((int) $pid, $wanted, true)) {
                        fail('Lidi, které na úkol zadal správce, z něj smí odebrat jen správce.', 403);
                    }
                }
            }

            $newLinks = null;
            if (array_key_exists('links', $in)) {
                [$newLinks, $linkErr] = clean_links($in['links']);
                if ($linkErr !== null) {
                    fail($linkErr);
                }
                if ($newLinks !== $task['links']) {
                    $set[] = 'title = title';   // jen aby se změnil čas poslední úpravy
                } else {
                    $newLinks = null;
                }
            }

            $pdo->beginTransaction();
            if ($set) {
                $set[]  = 'updated_at = ?';
                $args[] = now_iso();
                $args[] = $id;
                $pdo->prepare('UPDATE tasks SET ' . implode(', ', $set) . ' WHERE id = ?')->execute($args);
            }
            $helpers = array_key_exists('helpers', $in)
                ? set_helpers($id, $ids($in['helpers']), $newAssignee)
                : set_helpers($id, $task['helpers'], $newAssignee); // spolupachatel nemůže být zároveň hlavní pachatel
            if ($newLinks !== null) {
                set_links($id, $newLinks);
            }
            $pdo->commit();

            $fresh = get_task($id);
            log_task_changes($task, $fresh);
            $oldIds = array_values(array_filter(array_merge([$task['assignee_id']], $task['helpers'])));
            $curIds = array_values(array_filter(array_merge([$fresh['assignee_id']], $fresh['helpers'])));
            $added  = array_values(array_diff($curIds, $oldIds));

            // Kolo 16: čerstvý úkol (do `new_task_hold_min` minut od založení) o úpravách mlčí, oznámení odejde jedno a s konečnými údaji.
            // Kdyby doba držení už uplynula a jen ještě nedoběhl cron, pošle se oznámení teď, se stavem před touhle úpravou.
            $heldRow = held_row($id);
            if ($heldRow && $heldRow['due_at'] <= now_iso()) {
                release_held($id, $task);
                $heldRow = null;
            }
            $quiet = $heldRow !== null;

            if ($added && $fresh['completed_at'] === null && !$quiet) {
                notify_assigned($fresh, $added);
            }
            if (($newDue !== $task['due_date'] || $timeChanged)) {
                due_alert_arm($id);   // nová smrtolajna v minulosti se zpětně nehlásí, budoucí se ohlásí ve svůj čas
            }
            if (($newDue !== $task['due_date'] || $timeChanged) && $fresh['completed_at'] === null) {
                if (!$quiet) {
                    notify_due_changed($fresh, $task['due_date'], $newDue, $task['due_time'] ?? null, $newTime);
                }
                cover_reminders($fresh);
            }
            // Hlavní řešitel se v téhle kategorii přiřazuje poprvé? (hláška se ukáže tomu, kdo ho přiřadil)
            $first = $fresh['assignee_id'] !== null && $fresh['assignee_id'] !== $task['assignee_id']
                && claim_first_assign((int) $fresh['category_id']);
            out(['ok' => true, 'first_assign' => $first] + ($conflict ? ['conflict' => $conflict] : []));

        case 'task_move':
            $id    = (int) ($in['id'] ?? 0);
            $catId = (int) ($in['category_id'] ?? 0);
            $mv    = get_task($id);
            if (!$mv || !get_category($catId) || ($isProject && !project_can_see($mv, $pcat)) || ($isPrak && !praktikant_can_see($mv))) {
                fail('Úkol nebo kategorie neexistuje.', 404);
            }
            $before = !empty($in['before_id']) ? (int) $in['before_id'] : null;
            if ($isPrak) {
                if ($catId !== (int) $mv['category_id']) {
                    fail('Úkol jde přesouvat jen v rámci kategorie.', 403);
                }
                if ($before !== null && !praktikant_can_see(get_task($before))) {
                    $before = null;   // neviditelné úkoly se nezmiňují, úkol se prostě dá na konec
                }
            }
            if ($isProject) {
                if ($catId !== $pcat) {
                    fail('Úkol jde přesouvat jen v rámci kategorie.', 403);
                }
                if ($before !== null && !project_can_see(get_task($before), $pcat)) {
                    $before = null;   // neviditelné úkoly se nezmiňují, úkol se prostě dá na konec
                }
            }
            $pdo->beginTransaction();
            place_task($id, $catId, $before);
            $pdo->prepare('UPDATE tasks SET updated_at = ? WHERE id = ?')->execute([now_iso(), $id]);
            $pdo->commit();
            if ($catId !== (int) $mv['category_id']) {
                $ca = get_category((int) $mv['category_id'], true);
                $cb = get_category($catId, true);
                task_log($id, 'category', 'kategorie: ' . ($ca ? $ca['name'] : '?') . ' → ' . ($cb ? $cb['name'] : '?'));
            }
            if ($mv['assignee_id'] !== null) {
                claim_first_assign($catId);   // úkol s řešitelem v kategorii už je; přesun není „přiřazení“, hláška se kvůli němu neukazuje
            }
            out(['ok' => true]);

        case 'task_complete':
            $id   = (int) ($in['id'] ?? 0);
            $task = get_task($id);
            if (!$task || ($isProject && !project_can_see($task, $pcat)) || ($isPrak && !praktikant_can_see($task))) {
                fail('Úkol neexistuje.', 404);
            }
            $done = !empty($in['done']);
            if ($done === ($task['completed_at'] !== null)) {
                out(['ok' => true, 'personal' => [], 'ten' => false]);
            }
            // Samotné splnění / vrácení (historie, statistiky, opakování, zprávy na Discord) je společné s tlačítky na Discordu.
            $done_r   = task_set_done($id, $done, $who['name']);
            $personal = $done_r['personal'];
            $next     = $done_r['next'];
            $res = ['ok' => true, 'personal' => $personal, 'ten' => $done && ten_oclock()];
            if ($next !== null && !$isProject && !$isPrak) {
                $res['next'] = $next;   // vznikla další smrtolajna řady (rozhraní to oznámí)
            }
            if (!$isProject && !$isPrak) {
                $res['done_total'] = (int) meta_get('done_total', '0');   // ať se počítadlo v patičce srovná se serverem
            }
            out($res);

        case 'task_delete':
            // Úkol se nemaže doopravdy: přesune se do koše („Smazané“ v patičce) a jde obnovit.
            // Splněný úkol se do statistik počítá dál; smazaný nesplněný ne.
            $id = (int) ($in['id'] ?? 0);
            if (!get_task($id)) {
                fail('Úkol neexistuje.', 404);
            }
            $now = now_iso();
            $pdo->prepare('UPDATE tasks SET deleted_at = ?, deleted_by_cat = 0, shared = 0, praktikant_shared = 0, updated_at = ? WHERE id = ?')->execute([$now, $now, $id]);
            task_log($id, 'deleted', 'smazáno do koše');
            out(['ok' => true]);

        case 'task_restore':
            $id = (int) ($in['id'] ?? 0);
            $t  = get_task($id, true);
            if (!$t || $t['deleted_at'] === null) {
                fail('Úkol v koši není.', 404);
            }
            $to = !empty($in['category_id']) ? (int) $in['category_id'] : (int) $t['category_id'];
            if (!get_category($to)) {
                fail('Původní kategorie je smazaná. Vyber jinou kategorii, nebo nejdřív obnov celou kategorii.');
            }
            $pdo->prepare('UPDATE tasks SET deleted_at = NULL, deleted_by_cat = 0, shared = 0, praktikant_shared = 0, category_id = ?, position = ?, updated_at = ? WHERE id = ?')
                ->execute([$to, next_task_position($to), now_iso(), $id]);
            task_log($id, 'restored', 'obnoveno z koše');
            if ($t['completed_at'] !== null && (int) ($t['counted'] ?? 1) === 0) {
                count_completion($id);   // vrácený import hotových úkolů: po obnovení se do statistik vrátí s původním datem splnění
            }
            out(['ok' => true]);

        case 'task_purge':
            // Navždy: jen z koše. Splněný úkol zůstane ve statistikách (je v historii splnění).
            $id = (int) ($in['id'] ?? 0);
            $t  = get_task($id, true);
            if (!$t || $t['deleted_at'] === null) {
                fail('Úkol v koši není.', 404);
            }
            $pdo->beginTransaction();
            delete_tasks_where('id = ?', [$id]);
            $pdo->commit();
            out(['ok' => true]);

        case 'trash':
            out(fetch_trash());

        /* ---------------- Podúkoly (odškrtávací seznam v úkolu) ---------------- */
        case 'sub_add':
            $st = get_task((int) ($in['task_id'] ?? 0));
            if (!$canSee($st)) {
                fail('Úkol neexistuje.', 404);
            }
            $text = trim(preg_replace('/\s+/u', ' ', clean_text($in['text'] ?? '', SUBTASK_TEXT_MAX)) ?? '');
            if ($text === '') {
                fail('Podúkol potřebuje text.');
            }
            if (count(get_subtasks($st['id'])) >= SUBTASK_MAX) {
                fail('Nejvýše ' . SUBTASK_MAX . ' podúkolů u jednoho úkolu.');
            }
            add_subtasks($st['id'], [$text]);
            $pdo->prepare('UPDATE tasks SET updated_at = ? WHERE id = ?')->execute([now_iso(), $st['id']]);
            task_log($st['id'], 'sub', 'podúkol přidán: ' . log_q($text, 60));
            out(['ok' => true, 'subs' => get_subtasks($st['id'])]);

        case 'sub_update':
            $sub = get_subtask((int) ($in['id'] ?? 0));
            $st  = $sub ? get_task($sub['task_id']) : null;
            if (!$canSee($st)) {
                fail('Podúkol neexistuje.', 404);
            }
            if (array_key_exists('text', $in)) {
                $text = trim(preg_replace('/\s+/u', ' ', clean_text($in['text'], SUBTASK_TEXT_MAX)) ?? '');
                if ($text === '') {
                    fail('Podúkol potřebuje text.');
                }
                if ($text !== $sub['text']) {
                    $pdo->prepare('UPDATE subtasks SET text = ? WHERE id = ?')->execute([$text, $sub['id']]);
                    task_log($st['id'], 'sub', 'podúkol přejmenován: ' . log_q($sub['text'], 50) . ' → ' . log_q($text, 50));
                }
            }
            if (array_key_exists('done', $in)) {
                $dn = empty($in['done']) ? 0 : 1;
                if ($dn !== ($sub['done'] ? 1 : 0)) {
                    $pdo->prepare('UPDATE subtasks SET done = ? WHERE id = ?')->execute([$dn, $sub['id']]);
                    task_log($st['id'], 'sub', ($dn ? 'podúkol splněn: ' : 'podúkol vrácen: ') . log_q($sub['text'], 60));
                }
            }
            $pdo->prepare('UPDATE tasks SET updated_at = ? WHERE id = ?')->execute([now_iso(), $st['id']]);
            out(['ok' => true, 'subs' => get_subtasks($st['id'])]);

        case 'sub_delete':
            $sub = get_subtask((int) ($in['id'] ?? 0));
            $st  = $sub ? get_task($sub['task_id']) : null;
            if (!$canSee($st)) {
                fail('Podúkol neexistuje.', 404);
            }
            $pdo->prepare('DELETE FROM subtasks WHERE id = ?')->execute([$sub['id']]);
            $pdo->prepare('UPDATE tasks SET updated_at = ? WHERE id = ?')->execute([now_iso(), $st['id']]);
            task_log($st['id'], 'sub', 'podúkol odebrán: ' . log_q($sub['text'], 60));
            out(['ok' => true, 'subs' => get_subtasks($st['id'])]);

        case 'sub_move':   // změna pořadí podúkolů: podúkol se vloží před `before_id` (prázdné = na konec)
            $sub = get_subtask((int) ($in['id'] ?? 0));
            $st  = $sub ? get_task($sub['task_id']) : null;
            if (!$canSee($st)) {
                fail('Podúkol neexistuje.', 404);
            }
            $before = (int) ($in['before_id'] ?? 0);
            $order  = array_map(fn($x) => (int) $x['id'], get_subtasks($st['id']));
            if ($before > 0 && !in_array($before, $order, true)) {
                fail('Podúkol, před který se přesouvá, u tohoto úkolu není.', 404);
            }
            $rest = array_values(array_filter($order, fn($x) => $x !== (int) $sub['id']));
            $to   = $before > 0 && $before !== (int) $sub['id'] ? (int) array_search($before, $rest, true) : null;
            if ($before === (int) $sub['id']) {
                out(['ok' => true, 'subs' => get_subtasks($st['id'])]);   // před sebe sama: beze změny
            }
            array_splice($rest, $to ?? count($rest), 0, [(int) $sub['id']]);
            if ($rest !== $order) {
                $pdo->beginTransaction();
                $up = $pdo->prepare('UPDATE subtasks SET position = ? WHERE id = ? AND task_id = ?');
                foreach ($rest as $n => $sid) {
                    $up->execute([$n + 1, $sid, $st['id']]);
                }
                $pdo->prepare('UPDATE tasks SET updated_at = ? WHERE id = ?')->execute([now_iso(), $st['id']]);
                $pdo->commit();
                task_log($st['id'], 'sub', 'podúkol přesunut: ' . log_q($sub['text'], 60));
            }
            out(['ok' => true, 'subs' => get_subtasks($st['id'])]);

        /* ---------------- Fotky k úkolu (smí každý, kdo úkol vidí; jako podúkoly) ---------------- */
        case 'photo':   // GET: obrázek (náhled s &t=1); soubory leží mimo web, projdou jen přes přihlášení
            $ph = get_photo((int) ($_GET['id'] ?? 0));
            $pt = $ph ? get_task((int) $ph['task_id']) : null;
            if (!$canSee($pt)) {
                http_response_code(404);
                exit;
            }
            $path = photo_path((string) $ph['file'], !empty($_GET['t']));
            if (!empty($_GET['t']) && ($path === '' || !is_file($path))) {
                $path = photo_path((string) $ph['file']);
            }
            if ($path === '' || !is_file($path)) {
                http_response_code(404);
                exit;
            }
            $ext = strtolower(pathinfo($path, PATHINFO_EXTENSION));
            session_write_close();   // další obrázky se nemusí řadit do fronty za zámkem relace
            header('Content-Type: ' . ($ext === 'png' ? 'image/png' : ($ext === 'webp' ? 'image/webp' : 'image/jpeg')));
            header('Cache-Control: private, max-age=604800, immutable');
            header('X-Content-Type-Options: nosniff');
            header('Content-Disposition: inline; filename="foto-' . (int) $ph['id'] . '.' . ($ext === 'jpg' ? 'jpg' : $ext) . '"');
            header('Content-Length: ' . (string) filesize($path));
            readfile($path);
            exit;

        case 'photo_add':   // POST multipart: task_id + photo (soubor)
            if ($method !== 'POST') {
                fail('Špatná metoda.', 405);
            }
            if (!$_POST && !$_FILES && (int) ($_SERVER['CONTENT_LENGTH'] ?? 0) > 0) {
                fail('Fotka je moc velká pro server (limit nahrávání je ' . ini_get('post_max_size') . ').', 413);   // PHP přebytečná data zahodí celá
            }
            $pt = get_task((int) ($_POST['task_id'] ?? 0));
            if (!$canSee($pt)) {
                fail('Úkol neexistuje.', 404);
            }
            $up = $_FILES['photo'] ?? null;
            if (!$up || !is_array($up) || is_array($up['error'] ?? null)) {
                fail('Nevybrala se žádná fotka.');
            }
            if ((int) $up['error'] === UPLOAD_ERR_INI_SIZE || (int) $up['error'] === UPLOAD_ERR_FORM_SIZE) {
                fail('Fotka je moc velká pro server (limit nahrávání je ' . ini_get('upload_max_filesize') . ').', 413);
            }
            if ((int) $up['error'] !== UPLOAD_ERR_OK) {
                fail('Fotku se nepodařilo nahrát, zkus to znovu.');
            }
            if (count(get_photos((int) $pt['id'])) >= PHOTO_MAX_PER_TASK) {
                fail('Nejvýše ' . PHOTO_MAX_PER_TASK . ' fotek u jednoho úkolu.');
            }
            [$photo, $perr] = photo_store((int) $pt['id'], (string) $up['tmp_name'], (string) $who['name']);
            if ($photo === null) {
                fail((string) $perr);
            }
            $pdo->prepare('UPDATE tasks SET updated_at = ? WHERE id = ?')->execute([now_iso(), $pt['id']]);
            task_log((int) $pt['id'], 'photo', 'fotka přidána');
            out(['ok' => true, 'photo' => $photo, 'photos' => get_photos((int) $pt['id'])]);

        case 'photo_delete':
            $ph = get_photo((int) ($in['id'] ?? 0));
            $pt = $ph ? get_task((int) $ph['task_id']) : null;
            if (!$canSee($pt)) {
                fail('Fotka neexistuje.', 404);
            }
            photos_forget('SELECT file FROM task_photos WHERE id = ?', [(int) $ph['id']]);
            $pdo->prepare('DELETE FROM task_photos WHERE id = ?')->execute([(int) $ph['id']]);
            $pdo->prepare('UPDATE tasks SET updated_at = ? WHERE id = ?')->execute([now_iso(), $pt['id']]);
            task_log((int) $pt['id'], 'photo', 'fotka odebrána');
            out(['ok' => true, 'photos' => get_photos((int) $pt['id'])]);

        /* ---------------- Historie změn úkolu (vedoucí a superadmin) ---------------- */
        case 'task_history':
            $ht = get_task((int) ($_GET['task_id'] ?? 0), true);
            if (!$ht) {
                fail('Úkol neexistuje.', 404);
            }
            out(['ok' => true, 'history' => task_history((int) $ht['id'])]);

        /* ---------------- Šablony úkolů (vedoucí a superadmin) ---------------- */
        case 'templates':
            out(['ok' => true, 'templates' => templates_list()]);

        case 'template_save':
            if (isset($in['names']) && is_array($in['names']) && trim((string) ($in['name'] ?? '')) === '') {
                foreach ($in['names'] as $nm) {
                    if (is_string($nm) && trim($nm) !== '') {
                        $in['name'] = $nm;
                        break;
                    }
                }
            }
            [$tpl, $terr] = clean_template($in);
            if ($terr !== null) {
                fail($terr);
            }
            $tid = (int) ($in['id'] ?? 0);
            if ($tid > 0 && !get_template($tid)) {
                fail('Šablona neexistuje.', 404);
            }
            if ($tid < 1 && (int) $pdo->query('SELECT COUNT(*) FROM templates')->fetchColumn() >= TEMPLATE_MAX) {
                fail('Nejvýše ' . TEMPLATE_MAX . ' šablon. Nejdřív některou smaž.');
            }
            $mkVals = fn(array $x) => [$x['name'], $x['title'], $x['description'], json_encode($x['subs'], JSON_UNESCAPED_UNICODE),
                json_encode($x['links'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), $x['red_flag'], $x['recur_every'], $x['recur_unit'], $x['due_days'], $x['due_fixed'], $x['due_time']];
            if ($tid > 0) {
                $pdo->prepare('UPDATE templates SET name = ?, title = ?, description = ?, subs = ?, links = ?, red_flag = ?, recur_every = ?, recur_unit = ?, due_days = ?, due_fixed = ?, due_time = ? WHERE id = ?')
                    ->execute(array_merge($mkVals($tpl), [$tid]));
                out(['ok' => true, 'id' => $tid, 'ids' => [$tid], 'templates' => templates_list()]);
            }
            // Nová šablona: víc názvů najednou (`names`) znamená víc šablon (opakovaných úkolů) se stejným nastavením; název šablony je název úkolu.
            $tplNames = [$tpl['name']];
            $multi    = isset($in['names']) && is_array($in['names']);
            if ($multi) {
                $tplNames = [];
                foreach ($in['names'] as $nm) {
                    $nm = clean_text(is_string($nm) ? $nm : '', TEMPLATE_NAME_MAX);
                    if ($nm !== '' && !in_array($nm, $tplNames, true)) {
                        $tplNames[] = $nm;
                    }
                }
                if (!$tplNames) {
                    fail('Šablona potřebuje název.');
                }
            }
            $have = (int) $pdo->query('SELECT COUNT(*) FROM templates')->fetchColumn();
            if ($have + count($tplNames) > TEMPLATE_MAX) {
                fail('Nejvýše ' . TEMPLATE_MAX . ' šablon' . ($have < TEMPLATE_MAX ? ' (jde jich ještě ' . (TEMPLATE_MAX - $have) . ' přidat)' : '') . '. Nejdřív některou smaž.');
            }
            $newIds = [];
            $pdo->beginTransaction();
            try {
                $ins = $pdo->prepare('INSERT INTO templates (name, title, description, subs, links, red_flag, recur_every, recur_unit, due_days, due_fixed, due_time, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
                foreach ($tplNames as $nm) {
                    $one = $multi ? ['name' => $nm, 'title' => $nm] + $tpl : $tpl;   // jedno pole: název šablony = název úkolu (starší klient s vlastním `title` ho zachová)
                    $ins->execute(array_merge($mkVals($one), [now_iso()]));
                    $newIds[] = (int) $pdo->lastInsertId();
                }
                $pdo->commit();
            } catch (Throwable $e) {
                if ($pdo->inTransaction()) {
                    $pdo->rollBack();
                }
                throw $e;
            }
            out(['ok' => true, 'id' => $newIds[0], 'ids' => $newIds, 'templates' => templates_list()]);

        case 'template_delete':
            $tid = (int) ($in['id'] ?? 0);
            if (!get_template($tid)) {
                fail('Šablona neexistuje.', 404);
            }
            $pdo->prepare('DELETE FROM templates WHERE id = ?')->execute([$tid]);
            out(['ok' => true, 'templates' => templates_list()]);

        /* ---------------- Odběry kalendáře (vedoucí a superadmin) ---------------- */
        case 'cal_info':
            out(['ok' => true] + cal_pack($who, $isSuper));

        case 'cal_feed_set':
            $kind = (string) ($in['kind'] ?? '');
            $mode = (string) ($in['mode'] ?? 'on');   // on = založit / ukázat, regen = nová adresa (stará přestane platit), off = zrušit
            if ($kind === 'red') {
                fail('Odběr red flag se nevolí: červeně označené úkoly se samy zapisují do společného kalendáře, který napojuje superadmin.');
            }
            if (!in_array($kind, CAL_KINDS, true) || !in_array($mode, ['on', 'regen', 'off'], true)) {
                fail('Neplatná žádost.');
            }
            $acc = cal_account_key($who);
            if ($mode === 'off') {
                cal_feed_remove($acc, $kind);
            } else {
                if ($kind === 'mine' && cal_account_person($acc) < 1) {
                    fail('Odběr „moje smrtolajny“ potřebuje, aby ses v úkolníčku znal:a jako člověk. Superadmin si ho zvolí v „Přístupy“.');
                }
                cal_feed_make($acc, $kind, $mode === 'regen');
            }
            out(['ok' => true] + cal_pack($who, $isSuper));

        /* ---------------- Společný kalendář red flag (jen superadmin) ---------------- */
        case 'gcal_save':
            [$ok, $err] = gcal_connect((string) ($in['calendar'] ?? ''), (string) ($in['key'] ?? ''));
            if (!$ok) {
                fail($err, 422);
            }
            out(['ok' => true] + cal_pack($who, true));

        case 'gcal_sync':
            if (!gcal_enabled()) {
                fail('Společný kalendář není napojený.');
            }
            $res = gcal_sync(true);
            out(['ok' => true, 'sync' => $res] + cal_pack($who, true));

        case 'gcal_off':
            $left = gcal_disconnect(!empty($in['purge']));
            out(['ok' => true, 'left' => $left] + cal_pack($who, true));

        /* ---------------- Vlastní Google účet (jedním tlačítkem): kalendář „moje smrtolajny“ (vedoucí a superadmin) ---------------- */
        case 'gme_start':
            if ($method !== 'POST') {
                fail('Metoda není povolena.', 405);
            }
            if (!gme_ready()) {
                fail('Propojení s Google účtem není zapnuté. Superadmin ho zapne v config.php (viz README, část Kalendář).');
            }
            $acc = cal_account_key($who);
            if (cal_account_person($acc) < 1) {
                fail('Propojení potřebuje, aby ses v úkolníčku znal:a jako člověk. Superadmin si ho zvolí v „Přístupy“.');
            }
            out(['ok' => true, 'url' => gme_start_url($acc)]);

        case 'gme_sync':
            $acc = cal_account_key($who);
            if (!gme_row($acc)) {
                fail('Google účet není propojený.');
            }
            $res = gme_sync_account($acc, true);
            out(['ok' => true, 'sync' => $res] + cal_pack($who, $isSuper));

        case 'gme_off':
            if ($method !== 'POST') {
                fail('Metoda není povolena.', 405);
            }
            $gerr = gme_unlink(cal_account_key($who), !empty($in['purge']));
            out(['ok' => true, 'warn' => $gerr] + cal_pack($who, $isSuper));

        /* ---------------- Kolo 11: šablony celých kategorií (vedoucí a superadmin) ---------------- */
        case 'cat_templates':
            out(['ok' => true, 'cat_templates' => cattpls_list()]);

        case 'cat_template_save':
            if ($method !== 'POST') {
                fail('Metoda není povolena.', 405);
            }
            [$ctid, $cterr] = cattpl_save($in);
            if ($cterr !== null) {
                fail($cterr);
            }
            out(['ok' => true, 'id' => $ctid, 'cat_templates' => cattpls_list()]);

        case 'cat_template_delete':
            if ($method !== 'POST') {
                fail('Metoda není povolena.', 405);
            }
            $ctid = (int) ($in['id'] ?? 0);
            if (!get_cattpl($ctid)) {
                fail('Šablona neexistuje.', 404);
            }
            $pdo->prepare('DELETE FROM cat_templates WHERE id = ?')->execute([$ctid]);
            out(['ok' => true, 'cat_templates' => cattpls_list()]);

        case 'cat_template_run':
            if ($method !== 'POST') {
                fail('Metoda není povolena.', 405);
            }
            $ctpl = get_cattpl((int) ($in['id'] ?? 0));
            if (!$ctpl) {
                fail('Šablona neexistuje.', 404);
            }
            [$ccat, $cids, $cname, $cerr] = cattpl_instantiate($ctpl, (new DateTimeImmutable('today', tz()))->format('Y-m-d'), isset($in['name']) ? (string) $in['name'] : null);
            if ($cerr !== null) {
                fail($cerr);
            }
            foreach ($cids as $ctid) {
                if (($ct = get_task($ctid)) && $ct['assignee_id'] !== null) {
                    cover_reminders($ct);
                }
            }
            notify_cattpl_created($ctpl, $ccat, $cname, $cids, false);
            out(['ok' => true, 'category_id' => $ccat, 'name' => $cname, 'created' => count($cids), 'cat_templates' => cattpls_list()]);

        case 'cat_template_draft':
            $cdraft = cattpl_draft_from_category((int) ($_GET['category_id'] ?? $in['category_id'] ?? 0));
            if (!$cdraft) {
                fail('Kategorie neexistuje.', 404);
            }
            out(['ok' => true, 'draft' => $cdraft]);

        /* ---------------- Kolo 10: akce, balíčky, zápis ze schůzky, předání agendy, týdenní přehled ---------------- */
        case 'event_packs':
            out(['ok' => true, 'packs' => event_packs_list()]);

        case 'pack_save':
            [$pk, $err] = clean_pack($in);
            if ($err !== null) {
                fail($err);
            }
            event_packs_list();   // kdyby šlo o úplně první použití, ať se napřed založí vzory a tenhle balíček se k nim jen přidá
            $pjson = json_encode($pk['items'], JSON_UNESCAPED_UNICODE);
            if (!empty($in['id'])) {
                if (!get_pack((int) $in['id'])) {
                    fail('Balíček neexistuje.', 404);
                }
                $pdo->prepare('UPDATE event_packs SET name = ?, items = ? WHERE id = ?')->execute([$pk['name'], $pjson, (int) $in['id']]);
                $pid = (int) $in['id'];
            } else {
                if ((int) $pdo->query('SELECT COUNT(*) FROM event_packs')->fetchColumn() >= PACK_MAX) {
                    fail('Balíčků může být nejvýš ' . PACK_MAX . '. Nepotřebné smaž.');
                }
                $pdo->prepare('INSERT INTO event_packs (name, items, created_at) VALUES (?, ?, ?)')->execute([$pk['name'], $pjson, now_iso()]);
                $pid = (int) $pdo->lastInsertId();
            }
            out(['ok' => true, 'id' => $pid, 'packs' => event_packs_list()]);

        case 'pack_delete':
            if (!get_pack((int) ($in['id'] ?? 0))) {
                fail('Balíček neexistuje.', 404);
            }
            $pdo->prepare('DELETE FROM event_packs WHERE id = ?')->execute([(int) $in['id']]);   // akce, které z něj vznikly, si název balíčku pamatují
            out(['ok' => true, 'packs' => event_packs_list()]);

        case 'event_prior':
            $pn = clean_text($in['name'] ?? '', EVENT_NAME_MAX);
            out(['ok' => true, 'prior' => $pn === '' ? [] : event_prior($pn, !empty($in['pack_id']) ? (int) $in['pack_id'] : null, !empty($in['exclude_id']) ? (int) $in['exclude_id'] : null)]);

        case 'event_create':
            $skip = array_values(array_map('intval', (array) ($in['skip'] ?? [])));
            [$eid, $tids, $err] = event_create($in, $skip);
            if ($err !== null) {
                fail($err);
            }
            $ev = get_event($eid);
            try {
                notify_event_created($ev, $tids);
            } catch (Throwable $e) {
                error_log('ukolnicek akce zpráva: ' . $e->getMessage());
            }
            out(['ok' => true, 'id' => $eid, 'tasks' => count($tids), 'prior' => event_prior($ev['name'], $ev['pack_id'], $eid)]);

        case 'event_update':
            [$moved, $err] = event_update((int) ($in['id'] ?? 0), $in, !array_key_exists('reschedule', $in) || !empty($in['reschedule']));
            if ($err !== null) {
                fail($err);
            }
            if ($moved > 0 || !empty($in['announce'])) {
                try {
                    notify_event_moved(get_event((int) $in['id']), $moved);
                } catch (Throwable $e) {
                    error_log('ukolnicek akce posun: ' . $e->getMessage());
                }
            }
            out(['ok' => true, 'moved' => $moved]);

        case 'event_delete':
            if (!get_event((int) ($in['id'] ?? 0))) {
                fail('Akce neexistuje.', 404);
            }
            out(['ok' => true, 'trashed' => event_delete((int) $in['id'], !empty($in['with_tasks']))]);

        case 'event_retro':
            if (!event_retro_save((int) ($in['id'] ?? 0), (string) ($in['good'] ?? ''), (string) ($in['next'] ?? ''))) {
                fail('Akce neexistuje.', 404);
            }
            out(['ok' => true]);

        case 'tasks_bulk':
            [$tids, $err] = bulk_create($in);
            if ($err !== null) {
                fail($err);
            }
            try {
                notify_bulk_created($tids);
            } catch (Throwable $e) {
                error_log('ukolnicek zápis zpráva: ' . $e->getMessage());
            }
            out(['ok' => true, 'ids' => $tids]);

        case 'handover':
            $fromP = get_person((int) ($in['from_id'] ?? 0));
            if (!$fromP) {
                fail('Vyber, komu se úkoly berou.');
            }
            [$hres, $err] = handover_run((int) $fromP['id'], (array) ($in['moves'] ?? []));
            if ($err !== null) {
                fail($err);
            }
            try {
                notify_handover($fromP, $hres['by_target']);
            } catch (Throwable $e) {
                error_log('ukolnicek předání zpráva: ' . $e->getMessage());
            }
            out(['ok' => true, 'moved' => $hres['moved']]);

        case 'weekly_now':
            $wp = (int) ($who['person_id'] ?? 0);
            $wperson = $wp > 0 ? get_person($wp) : null;
            if (!$wperson) {
                fail('Nejsi v seznamu lidí, přehled nemám komu poslat. Superadmin si může svého člověka zvolit v nastavení.');
            }
            if ((string) $wperson['discord_id'] === '' || (string) cfg('discord_bot_token', '') === '') {
                fail('Přehled chodí soukromou zprávou na Discordu, k tomu je potřeba Discord ID u tvého jména a bot v config.php.');
            }
            out(['ok' => true, 'sent' => weekly_digest_run(null, $wp)]);

        case 'discord_info':
            $pubKey = trim((string) cfg('discord_public_key', ''));
            $base   = rtrim((string) cfg('base_url', ''), '/');
            out(['ok' => true,
                'sodium' => function_exists('sodium_crypto_sign_verify_detached'),
                'public_key_set' => $pubKey !== '', 'public_key_valid' => $pubKey !== '' && ctype_xdigit($pubKey) && strlen($pubKey) === 64,
                'buttons_on' => dc_buttons_on(), 'buttons_cfg' => (bool) cfg('discord_buttons', true),
                'endpoint' => $base !== '' ? $base . '/discord.php' : '',
                'bot' => (string) cfg('discord_bot_token', '') !== '', 'channel_bot' => (string) cfg('discord_channel_id', '') !== '' && (string) cfg('discord_bot_token', '') !== '',
                'channel_webhook' => (string) cfg('discord_channel_webhook', '') !== '',
                'backup_on' => (bool) cfg('backup_discord', true), 'backup_password_set' => mb_strlen((string) cfg('backup_discord_password', '')) >= 8,
                'backup_last' => meta_get('backup_discord_last', ''), 'backup_ok_at' => meta_get('backup_discord_ok_at', ''),
                'backup_error' => meta_get('backup_discord_error', ''), 'backup_error_at' => meta_get('backup_discord_error_at', ''),
                'weekly_on' => (bool) cfg('weekly_digest', true), 'weekly_day' => (int) cfg('weekly_digest_day', 1), 'weekly_hour' => (int) cfg('weekly_digest_hour', cfg('reminder_hour', 8)),
                'weekly_people' => (int) $pdo->query("SELECT COUNT(*) FROM people WHERE weekly = 1 AND discord_id <> '' AND dm_enabled = 1")->fetchColumn(),
                // Deník příchozích požadavků od Discordu (nejnovější první): bez něj se nepozná, jestli kliknutí na server vůbec dojde.
                'hits' => $pdo->query('SELECT at, kind, detail, ms, ok FROM dc_hits ORDER BY id DESC LIMIT 8')->fetchAll(),
            ]);

        case 'discord_check_endpoint':
            $base = rtrim((string) cfg('base_url', ''), '/');
            if ($base === '') {
                fail('V config.php chybí base_url, bez něj nepoznám adresu discord.php.');
            }
            $pr = dc_probe_endpoint($base . '/discord.php');
            out(['ok' => (bool) $pr['ok'], 'msg' => $pr['msg'], 'ms' => $pr['ms'], 'http' => $pr['http'], 'detail' => (string) ($pr['detail'] ?? ''), 'ray' => (string) ($pr['ray'] ?? '')]);

        case 'discord_backup_now':
            $br = backup_discord_run(true);
            $bm = (string) $br['msg'];   // věta pro okno Discord (výsledek se tam píše pod seznam nastavení)
            out(['ok' => (bool) $br['ok'], 'msg' => !$br['ok'] ? 'Záloha se nepovedla: ' . $bm : (!empty($br['sent']) ? 'Záloha: ' . $bm . '. Do kanálu dorazí během chvilky.' : 'Záloha se teď neposlala: ' . $bm . '.')]);

        case 'discord_test_buttons':
            if (!dc_buttons_on()) {
                fail('Tlačítka nejsou zapnutá: do config.php patří discord_public_key (z Discord Developer Portalu) a PHP musí mít rozšíření sodium.');
            }
            if ((string) cfg('discord_channel_id', '') === '' || (string) cfg('discord_bot_token', '') === '') {
                fail('Tlačítka ve společném kanálu potřebují v config.php discord_bot_token a discord_channel_id (přes webhook se tlačítka poslat nedají).');
            }
            // Posílá se rovnou (ne přes frontu): superadmin musí hned vidět, jestli to Discord přijal, a když ne, proč.
            [$tbOk, $tbErr] = discord_post_channel('🧪 **Zkouška tlačítek zmrT.** Klikni na tlačítko: když se ti ukáže zpráva, že tlačítka fungují, je všechno nastavené správně.',
                null, [dc_row([['type' => 2, 'style' => 1, 'label' => 'Zkouška', 'emoji' => ['name' => '🧪'], 'custom_id' => 'zt']])]);
            if (!$tbOk) {
                fail('Zkouška se do kanálu neodeslala. ' . discord_error_hint($tbErr));   // 4xx, ne 5xx: proxy (Cloudflare) by 5xx s popisem chyby mohla nahradit vlastní stránkou
            }
            out(['ok' => true, 'msg' => 'Zkouška je v kanálu. Klikni v Discordu na její tlačítko: když se ti ukáže zpráva, že tlačítka fungují, je všechno v pořádku.']);

        /* ---------------- Kategorie ---------------- */
        case 'cat_create':
            $name = clean_text($in['name'] ?? '', 80);
            if ($name === '') {
                fail('Kategorie potřebuje název.');
            }
            $color = valid_color($in['color'] ?? null) ? $in['color'] : '#377D69';
            $pw    = trim((string) ($in['project_password'] ?? ''));
            if ($err = project_password_error(0, $pw, 'check_password')) {
                fail($err);
            }
            $mode  = 'tasks';
            if (array_key_exists('praktikant_mode', $in)) {
                $mode = (string) $in['praktikant_mode'];
                if (!in_array($mode, ['tasks', 'all'], true)) {
                    fail('Neplatné nastavení pro praktikanty.');
                }
                if ($mode === 'all' && !praktikant_role_on()) {
                    fail('Heslo pro praktikanty není nastavené (v patičce „Přístupy“).');
                }
            }
            $pmode = 'marked';
            if (array_key_exists('project_mode', $in)) {
                $pmode = (string) $in['project_mode'];
                if (!in_array($pmode, ['marked', 'all'], true)) {
                    fail('Neplatné nastavení viditelnosti pro heslo k projektu.');
                }
                if ($pmode === 'all' && $pw === '') {
                    $pmode = 'marked';   // bez hesla není co zpřístupňovat
                }
            }
            $pos   = (float) $pdo->query('SELECT COALESCE(MAX(position), 0) + 1 FROM categories')->fetchColumn();
            $pdo->prepare('INSERT INTO categories (name, color, position, project_password, praktikant_mode, project_mode) VALUES (?, ?, ?, ?, ?, ?)')->execute([$name, $color, $pos, $pw, $mode, $pmode]);
            out(['ok' => true, 'id' => (int) $pdo->lastInsertId()]);

        case 'cat_update':
            $id  = (int) ($in['id'] ?? 0);
            $cur = get_category($id);
            if (!$cur) {
                fail('Kategorie neexistuje.', 404);
            }
            $set  = [];
            $args = [];
            if (array_key_exists('name', $in)) {
                $n = clean_text($in['name'], 80);
                if ($n === '') {
                    fail('Kategorie potřebuje název.');
                }
                $set[] = 'name = ?';
                $args[] = $n;
            }
            if (array_key_exists('color', $in) && valid_color($in['color'])) {
                $set[] = 'color = ?';
                $args[] = $in['color'];
            }
            if (array_key_exists('collapsed', $in)) {
                $set[] = 'collapsed = ?';
                $args[] = $in['collapsed'] ? 1 : 0;
            }
            if (array_key_exists('hidden', $in)) {
                $set[]  = 'hidden = ?';
                $args[] = $in['hidden'] ? 1 : 0;
            }
            if (array_key_exists('solved', $in)) {
                $set[]  = 'solved = ?';
                $args[] = $in['solved'] ? 1 : 0;
            }
            $pwRemoved = false;
            if (array_key_exists('project_password', $in)) {
                $pw = trim((string) $in['project_password']);
                if ($err = project_password_error($id, $pw, 'check_password')) {
                    fail($err);
                }
                $set[]     = 'project_password = ?';
                $args[]    = $pw;
                $pwRemoved = $pw === '';
            }
            // Co vidí ten, kdo se přihlásí heslem k projektu: jen označené úkoly, nebo celou kategorii (i s úkoly, které teprve vzniknou –
            // třeba z balíčku akce nebo ze šablony). Přepnutí zpět na „jen označené“ začíná od nuly, stejně jako u praktikantů.
            $resetProj = false;
            if (array_key_exists('project_mode', $in) && !$pwRemoved) {
                $pm = (string) $in['project_mode'];
                if (!in_array($pm, ['marked', 'all'], true)) {
                    fail('Neplatné nastavení viditelnosti pro heslo k projektu.');
                }
                if ($pm !== (string) $cur['project_mode']) {
                    $hasPw = array_key_exists('project_password', $in) ? trim((string) $in['project_password']) !== '' : (string) $cur['project_password'] !== '';
                    if ($pm === 'all' && !$hasPw) {
                        fail('Kategorie nemá heslo k projektu, nemá komu úkoly zpřístupnit.');
                    }
                    $set[]     = 'project_mode = ?';
                    $args[]    = $pm;
                    $resetProj = $pm === 'marked';
                }
            }
            // Co v kategorii vidí praktikant: jen označené úkoly, nebo celou. Přepnutí zpět na „jen označené“ začíná od nuly
            // (označení, která při „celé kategorii“ nic neznamenala, se nesmí najednou projevit).
            $resetPrak = false;
            if (array_key_exists('praktikant_mode', $in)) {
                $m = (string) $in['praktikant_mode'];
                if (!in_array($m, ['tasks', 'all'], true)) {
                    fail('Neplatné nastavení pro praktikanty.');
                }
                if ($m !== (string) $cur['praktikant_mode']) {
                    if ($m === 'all' && !praktikant_role_on()) {
                        fail('Heslo pro praktikanty není nastavené (v patičce „Přístupy“).');
                    }
                    $set[]     = 'praktikant_mode = ?';
                    $args[]    = $m;
                    $resetPrak = $m === 'tasks';
                }
            }
            if ($set) {
                $args[] = $id;
                $pdo->beginTransaction();
                $pdo->prepare('UPDATE categories SET ' . implode(', ', $set) . ' WHERE id = ?')->execute($args);
                if ($pwRemoved) {
                    unshare_category_tasks($id, 'project');   // po zrušení hesla se označení úkolů vymaže
                }
                if ($resetPrak) {
                    unshare_category_tasks($id, 'praktikant');
                }
                if ($resetProj) {
                    unshare_category_tasks($id, 'project');
                }
                $pdo->commit();
            }
            out(['ok' => true]);

        /* ---------------- Heslo pro praktikanty (jen správce) ---------------- */
        case 'praktikant_set':
            $pw = trim((string) ($in['password'] ?? ''));
            if ($err = praktikant_password_error($pw, 'check_password')) {
                fail($err);
            }
            set_praktikant_password($pw);
            out(['ok' => true, 'password' => $pw]);

        case 'cat_move':
            $id = (int) ($in['id'] ?? 0);
            if (!get_category($id)) {
                fail('Kategorie neexistuje.', 404);
            }
            $pdo->beginTransaction();
            place_category($id, !empty($in['before_id']) ? (int) $in['before_id'] : null);
            $pdo->commit();
            out(['ok' => true]);

        case 'cat_delete':
            // Kategorie se nemaže doopravdy: přesune se do koše („Smazané“ v patičce) i s úkoly, které se nepřesunuly jinam.
            $id = (int) ($in['id'] ?? 0);
            if (!get_category($id)) {
                fail('Kategorie neexistuje.', 404);
            }
            if ((int) $pdo->query('SELECT COUNT(*) FROM categories WHERE deleted_at IS NULL')->fetchColumn() <= 1) {
                fail('Poslední kategorii nelze smazat.');
            }
            $cnt = $pdo->prepare('SELECT COUNT(*) FROM tasks WHERE category_id = ? AND deleted_at IS NULL');
            $cnt->execute([$id]);
            $hasTasks = (int) $cnt->fetchColumn() > 0;
            $to       = (int) ($in['move_to'] ?? 0);
            $moveTo   = ($to && $to !== $id && get_category($to)) ? $to : 0;

            // Smazání kategorie SE ÚKOLY nejde provést bez potvrzovacího slova (vynucuje i server, ne jen stránka).
            if ($hasTasks && $moveTo === 0 && !confirm_word_ok($in['confirm'] ?? '')) {
                fail('Smazání kategorie i s úkoly vyžaduje potvrzení: napiš slovo „' . DELETE_CONFIRM_WORD . '“.', 400);
            }

            $now = now_iso();
            $pdo->beginTransaction();
            unshare_category_tasks($id);   // označení „viditelný“ se nesmí přenést do jiné kategorie (ani zůstat v koši)
            if ($moveTo) {
                $q = $pdo->prepare('SELECT id FROM tasks WHERE category_id = ? AND deleted_at IS NULL ORDER BY position, id');
                $q->execute([$id]);
                foreach ($q->fetchAll(PDO::FETCH_COLUMN) as $tid) {
                    place_task((int) $tid, $moveTo, null);
                }
            } else {
                $pdo->prepare('UPDATE tasks SET deleted_at = ?, deleted_by_cat = 1, updated_at = ? WHERE category_id = ? AND deleted_at IS NULL')
                    ->execute([$now, $now, $id]);
            }
            retire_local_people($id);   // lidé jen pro tuhle kategorii: kdo je ještě na nějakém úkolu, zůstane (bez nabízení); ostatní se vrátí s kategorií
            $pdo->prepare("UPDATE categories SET deleted_at = ?, project_password = '', hidden = 0 WHERE id = ?")->execute([$now, $id]);
            $pdo->commit();
            out(['ok' => true]);

        case 'cat_restore':
            $id = (int) ($in['id'] ?? 0);
            $c  = get_category($id, true);
            if (!$c || $c['deleted_at'] === null) {
                fail('Kategorie v koši není.', 404);
            }
            $pos = (float) $pdo->query('SELECT COALESCE(MAX(position), 0) + 1 FROM categories')->fetchColumn();
            $pdo->beginTransaction();
            $pdo->prepare('UPDATE categories SET deleted_at = NULL, hidden = 0, position = ? WHERE id = ?')->execute([$pos, $id]);
            // vrátí se úkoly, které se smazaly spolu s ní; ty, které někdo smazal dřív zvlášť, zůstanou v koši
            $pdo->prepare('UPDATE tasks SET deleted_at = NULL, deleted_by_cat = 0, shared = 0, praktikant_shared = 0, updated_at = ? WHERE category_id = ? AND deleted_by_cat = 1')
                ->execute([now_iso(), $id]);
            $pdo->commit();
            out(['ok' => true]);

        case 'cat_purge':
            // Navždy: jen z koše. Úkoly se smažou doopravdy, splněné ale zůstanou ve statistikách.
            $id = (int) ($in['id'] ?? 0);
            $c  = get_category($id, true);
            if (!$c || $c['deleted_at'] === null) {
                fail('Kategorie v koši není.', 404);
            }
            $cnt = $pdo->prepare('SELECT COUNT(*) FROM tasks WHERE category_id = ?');
            $cnt->execute([$id]);
            if ((int) $cnt->fetchColumn() > 0 && !confirm_word_ok($in['confirm'] ?? '')) {
                fail('Trvalé smazání kategorie s úkoly vyžaduje potvrzení: napiš slovo „' . DELETE_CONFIRM_WORD . '“.', 400);
            }
            $pdo->beginTransaction();
            delete_tasks_where('category_id = ?', [$id]);
            retire_local_people($id, true);
            $pdo->prepare('DELETE FROM categories WHERE id = ?')->execute([$id]);
            $pdo->commit();
            out(['ok' => true]);

        /* ---------------- Lidé ---------------- */
        case 'person_save':
            $name = clean_text($in['name'] ?? '', 60);
            if ($name === '') {
                fail('Jméno je povinné.');
            }
            $did = trim((string) ($in['discord_id'] ?? ''));
            if ($did !== '' && !preg_match('/^\d{15,25}$/', $did)) {
                fail('Discord ID má být číslo o 17–20 cifrách (ne přezdívka).');
            }
            $color = valid_color($in['color'] ?? null) ? $in['color'] : '#6d6e8f';
            if (!empty($in['id'])) {
                $cur = get_person((int) $in['id']);
                if (!$cur) {
                    fail('Člověk neexistuje.', 404);
                }
                if (!$isSuper) {
                    // Vedoucí smí sám u sebe jen zapnout či vypnout soukromé zprávy z Discordu. Lidi jen pro kategorii smí přejmenovat
                    // a přebarvit; Discord ID, „nabízet“ a společné lidi mění jen superadmin.
                    $myself = (int) $cur['id'] === (int) $who['person_id'];
                    $local  = $cur['category_id'] !== null;
                    if (!$myself && !$local) {
                        fail('Společné lidi a jejich Discord ID mění jen superadmin.', 403);
                    }
                    if ($did !== (string) $cur['discord_id']) {
                        fail('Discord ID mění jen superadmin.', 403);
                    }
                    if (array_key_exists('offered', $in) && (empty($in['offered']) ? 0 : 1) !== (int) $cur['offered']) {
                        fail('Tohle nastavení mění jen superadmin.', 403);
                    }
                    if ($myself) {
                        if ($name !== (string) $cur['name'] || strtolower($color) !== strtolower((string) $cur['color'])) {
                            fail('U sebe smíš měnit jen soukromé zprávy z Discordu. Jméno a barvu mění superadmin.', 403);
                        }
                    } elseif (array_key_exists('dm_enabled', $in) && (empty($in['dm_enabled']) ? 0 : 1) !== (int) $cur['dm_enabled']) {
                        fail('Soukromé zprávy ostatním nastavuje jen daný člověk (nebo superadmin).', 403);
                    }
                    if (!$myself && array_key_exists('weekly', $in) && (empty($in['weekly']) ? 0 : 1) !== (int) $cur['weekly']) {
                        fail('Týdenní přehled „co hoří“ si zapíná každý vedoucí sám (nebo superadmin).', 403);
                    }
                }
                if ($cur['category_id'] !== null && local_name_taken((int) $cur['category_id'], $name, (int) $cur['id'])) {
                    fail('V téhle kategorii už „' . $name . '“ je.');
                }
                // Přepínač soukromých zpráv: když ho požadavek neobsahuje, zůstane, jak byl.
                $dm      = array_key_exists('dm_enabled', $in) ? (empty($in['dm_enabled']) ? 0 : 1) : (int) $cur['dm_enabled'];
                // Přepínač „nabízet?“: když ho požadavek neobsahuje, zůstane, jak byl.
                $offered = array_key_exists('offered', $in) ? (empty($in['offered']) ? 0 : 1) : (int) $cur['offered'];
                // Týdenní přehled „co hoří“: když ho požadavek neobsahuje, zůstane, jak byl.
                $weekly  = array_key_exists('weekly', $in) ? (empty($in['weekly']) ? 0 : 1) : (int) $cur['weekly'];
                $pdo->prepare('UPDATE people SET name = ?, discord_id = ?, color = ?, dm_enabled = ?, offered = ?, weekly = ? WHERE id = ?')
                    ->execute([$name, $did, $color, $dm, $offered, $weekly, (int) $in['id']]);
                out(['ok' => true, 'id' => (int) $in['id']]);
            }
            // Nový člověk: pro celý systém jen superadmin; vedoucí jen pro jednu kategorii, která má heslo k projektu (a bez Discord ID).
            $newCat = !empty($in['category_id']) ? (int) $in['category_id'] : null;
            if (!$isSuper) {
                if ($newCat === null) {
                    fail('Lidi pro celý úkolníček přidává jen superadmin. Ty můžeš přidat člověka jen pro jednu kategorii.', 403);
                }
                if ($did !== '') {
                    fail('Discord ID zadává jen superadmin.', 403);
                }
            }
            if ($newCat !== null) {
                $cc = get_category($newCat);
                if (!$cc) {
                    fail('Kategorie neexistuje.', 404);
                }
                if ((string) $cc['project_password'] === '') {
                    fail('Lidi jen pro jednu kategorii jde zadávat u kategorie, která má heslo k projektu.');
                }
                if (local_people_count($newCat) >= PROJECT_PEOPLE_MAX) {
                    fail('V jedné kategorii může být nejvýše ' . PROJECT_PEOPLE_MAX . ' lidí zadaných zvlášť.');
                }
                if (local_name_taken($newCat, $name)) {
                    fail('V téhle kategorii už „' . $name . '“ je.');
                }
            }
            $dm      = array_key_exists('dm_enabled', $in) && empty($in['dm_enabled']) ? 0 : 1;
            $offered = array_key_exists('offered', $in) && empty($in['offered']) ? 0 : 1;
            $pdo->prepare('INSERT INTO people (name, discord_id, color, dm_enabled, offered, category_id) VALUES (?, ?, ?, ?, ?, ?)')
                ->execute([$name, $did, $color, $dm, $offered, $newCat]);
            out(['ok' => true, 'id' => (int) $pdo->lastInsertId()]);

        case 'person_delete':
            // Výslovně (nespoléhá na kaskádové mazání v SQLite): z úkolů zmizí jako pachatel i spolupachatel,
            // historie splnění pro statistiky zůstane.
            $pid = (int) ($in['id'] ?? 0);
            if (!$isSuper) {
                $pp = get_person($pid);
                if ($pp && $pp['category_id'] === null) {
                    fail('Společné lidi odebírá jen superadmin. Ty můžeš odebrat jen člověka z jedné kategorie.', 403);
                }
            }
            if (!$isSuper && leader_for_person($pid)) {
                fail('Člověka, který je vedoucí s vlastním heslem, smí odebrat jen superadmin.', 403);
            }
            $pdo->beginTransaction();
            $pdo->prepare('UPDATE tasks SET assignee_id = NULL WHERE assignee_id = ?')->execute([$pid]);
            $pdo->prepare('DELETE FROM task_helpers WHERE person_id = ?')->execute([$pid]);
            $pdo->prepare('DELETE FROM comment_mentions WHERE person_id = ?')->execute([$pid]);
            $pdo->prepare('DELETE FROM leaders WHERE person_id = ?')->execute([$pid]);   // vedoucí s osobním heslem zaniká s člověkem
            if ($isSuper && super_person_id() === $pid) {
                meta_set('super_person_id', '0');
            }
            $pdo->prepare('DELETE FROM people WHERE id = ?')->execute([$pid]);
            $pdo->commit();
            out(['ok' => true]);

        /* ---------------- Komentáře a zmínky (@) ---------------- */
        // Všechny role u úkolů, které smějí vidět. Vedoucí si zobrazením komentářů přečte své zmínky.
        case 'comments':
            $id   = (int) ($_GET['task_id'] ?? 0);
            $task = get_task($id);
            if (!$task || ($isProject && !project_can_see($task, $pcat)) || ($isPrak && !praktikant_can_see($task))) {
                fail('Úkol neexistuje.', 404);
            }
            $newIds = [];   // komentaře se zmínkou tohoto člověka, které do teď nečetl (v rozhraní se zvýrazní)
            $mine   = null; // stav mých zmínek: id komentáře => přečteno / připnuto
            if (!empty($who['person_id'])) {
                $mine   = mention_states($id, (int) $who['person_id']);
                $newIds = array_map('intval', array_keys(array_filter($mine, fn($m) => !$m['read'])));
            }
            $marked = !empty($who['person_id']) ? mark_mentions_read($id, (int) $who['person_id']) : 0;
            if ($mine !== null) {   // ručně označené jako nepřečtené zůstávají nepřečtené, ostatní se otevřením přečetly
                $after = mention_states($id, (int) $who['person_id']);
                $mine  = $after;
            }
            out(['ok' => true, 'comments' => comments_for_task($id), 'marked' => $marked, 'new_ids' => $newIds, 'mine' => $mine === null ? new stdClass() : (object) $mine]);

        // Moje zmínka: přečtená / nepřečtená a připnutá k vyřešení (zobrazí se nahoře na úvodní stránce).
        case 'mention_set':
            if (empty($who['person_id'])) {
                fail('Zmínky mají jen vedoucí (a superadmin, který si v nastavení zvolí svého člověka).', 403);
            }
            $cid = (int) ($in['comment_id'] ?? 0);
            $rd  = array_key_exists('read', $in) ? !empty($in['read']) : null;
            $pn  = array_key_exists('pinned', $in) ? !empty($in['pinned']) : null;
            if ($rd === null && $pn === null) {
                fail('Není co změnit.');
            }
            if (!mention_set_state($cid, (int) $who['person_id'], $rd, $pn)) {
                fail('Taková zmínka neexistuje.', 404);
            }
            out(['ok' => true, 'mentions' => my_mentions((int) $who['person_id'])]);

        case 'comment_add':
            $id   = (int) ($in['task_id'] ?? 0);
            $task = get_task($id);
            if (!$task || ($isProject && !project_can_see($task, $pcat)) || ($isPrak && !praktikant_can_see($task))) {
                fail('Úkol neexistuje.', 404);
            }
            $body = clean_text(str_replace("\r", '', (string) ($in['body'] ?? '')), COMMENT_MAX);
            if ($body === '') {
                fail('Napiš komentář.');
            }
            // Zmínit lze jen člověka, kterého daná role vidí (vedoucí a superadmin všechny, ostatní jen ty z viditelných úkolů).
            if ($isProject || $isPrak) {
                $st      = fetch_state($isProject ? $pcat : null, $isPrak, $who, null);
                $allowed = array_flip(array_map(fn($p) => (int) $p['id'], $st['people']));
            } else {
                $allowed = null;
            }
            $mentioned = [];
            foreach (comment_mention_ids($body) as $pid) {
                $p = mentionable_person($pid);
                if ($p && ($allowed === null || isset($allowed[$pid]))) {
                    $mentioned[$pid] = $p;
                }
            }
            // Zmínka, která neprošla kontrolou, se z textu vyřadí (nezůstane z ní nesmyslný odkaz).
            $body = preg_replace_callback('/@\[(\d{1,9})\]/', fn($m) => isset($mentioned[(int) $m[1]]) ? $m[0] : '', $body);
            $body = trim((string) $body);
            if ($body === '') {
                fail('Napiš komentář.');
            }
            $now = now_iso();
            $pdo->beginTransaction();
            $pdo->prepare('INSERT INTO comments (task_id, author_kind, author_ref, author_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?)')
                ->execute([$id, $who['kind'], (int) $who['ref'], $who['name'], $body, $now]);
            $cid = (int) $pdo->lastInsertId();
            foreach ($mentioned as $pid => $p) {
                // Vedoucí, který zmínil sám sebe, to nemusí číst ani dostávat na Discord.
                $self = !empty($who['person_id']) && (int) $who['person_id'] === $pid;
                $pdo->prepare('INSERT INTO comment_mentions (comment_id, person_id, read_at) VALUES (?, ?, ?)')->execute([$cid, $pid, $self ? $now : null]);
            }
            $pdo->commit();
            $toDm = array_values(array_filter($mentioned, fn($p) => !(!empty($who['person_id']) && (int) $who['person_id'] === (int) $p['id'])));
            $noDm = [];
            if ($toDm) {
                try {
                    $noDm = notify_mention($task, $who['name'], $body, $toDm);
                } catch (Throwable $e) {
                    error_log('ukolnicek zmínka: ' . $e->getMessage());
                }
            }
            out(['ok' => true, 'id' => $cid, 'comments' => comments_for_task($id), 'no_dm' => $noDm]);

        case 'comment_delete':
            $cid = (int) ($in['id'] ?? 0);
            $st  = $pdo->prepare('SELECT * FROM comments WHERE id = ?');
            $st->execute([$cid]);
            $cm = $st->fetch();
            $task = $cm ? get_task((int) $cm['task_id']) : null;
            if (!$cm || !$task || ($isProject && !project_can_see($task, $pcat)) || ($isPrak && !praktikant_can_see($task))) {
                fail('Komentář neexistuje.', 404);
            }
            $mine = $cm['author_kind'] === $who['kind'] && (int) $cm['author_ref'] === (int) $who['ref'];
            if (!$isSuper && !$mine) {
                fail('Cizí komentář smí smazat jen superadmin.', 403);
            }
            $pdo->beginTransaction();
            $pdo->prepare('DELETE FROM comment_mentions WHERE comment_id = ?')->execute([$cid]);
            $pdo->prepare('DELETE FROM comments WHERE id = ?')->execute([$cid]);
            $pdo->commit();
            out(['ok' => true, 'comments' => comments_for_task((int) $cm['task_id'])]);

        /* ---------------- Zapamatované zobrazení (každý účet zvlášť) ---------------- */
        case 'prefs_set':
            prefs_set($account, clean_prefs($in['prefs'] ?? []));
            out(['ok' => true]);

        /* ---------------- „Kdo jsi?“ při prvním přihlášení: odpovězeno, příště už ne ---------------- */
        case 'intro_done':
            if ($method !== 'POST') {
                fail('Metoda není povolena.', 405);
            }
            // Odpověď (nepovinná: tichý zápis z prohlížeče, který už odpověď zná, ji nemá) se připíše do textového souboru na serveru.
            // Příznak „odpovězeno“ se nastaví první; kdyby zápis do souboru selhal, vrátí se zpátky a prohlížeč to zkusí příště.
            $answer = intro_clean_answer($in['answer'] ?? '');
            $first  = intro_mark((string) $who['kind'], (int) $who['ref']);
            if ($first && $answer !== '' && !intro_log((string) $who['kind'], (string) $who['name'], $answer)) {
                intro_set((string) $who['kind'], (int) $who['ref'], false);
                fail('Odpověď se nepodařilo zapsat do souboru na serveru (zkontroluj práva ke složce data/).', 500);
            }
            out(['ok' => true]);

        /* ---------------- Nové heslo po obnově (povinné) ---------------- */
        case 'password_change':
            if (!$mustChange) {
                fail('Heslo si sám neměníš. Změnu ti udělá superadmin, nebo si zažádej o nové na přihlašovací obrazovce („Zapomenuté heslo“).', 403);
            }
            $pw = trim((string) ($in['password'] ?? ''));
            if ($isSuper) {
                if ($err = super_password_error($pw)) {
                    fail($err);
                }
                $_SESSION['sv'] = super_set_password($pw);
            } else {
                if ($pw === '') {
                    fail('Zvol si nové heslo.');
                }
                if ($err = leader_password_error($pw, (int) $leader['id'], 'check_password', true)) {
                    fail($err);
                }
                leader_set_password((int) $leader['id'], $pw);
                $_SESSION['lv'] = (string) get_leader((int) $leader['id'])['pw_ver'];
            }
            unset($_SESSION['must_change']);
            $fresh = $isSuper ? null : get_leader((int) $leader['id']);
            out(['ok' => true] + ($fresh ? ['leader' => ['name' => $fresh['name'], 'greeting' => leader_greeting_text($fresh)]] : []));

        /* ---------------- Superadmin: heslo, Discord ID, můj člověk (jen superadmin) ---------------- */
        case 'super_info':
            out(['ok' => true, 'discord_id' => super_discord_id(), 'person_id' => super_person_id(), 'password_in_app' => super_password_hash() !== '',
                'password_min' => SUPER_PASSWORD_MIN]);

        case 'super_save':
            if (array_key_exists('discord_id', $in)) {
                $did = trim((string) $in['discord_id']);
                if ($did !== '' && !preg_match('/^\d{15,25}$/', $did)) {
                    fail('Discord ID má být číslo o 17–20 cifrách (ne přezdívka).');
                }
                meta_set('super_discord_id', $did);
            }
            if (array_key_exists('person_id', $in)) {
                $sp = (int) $in['person_id'];
                if ($sp > 0 && !mentionable_person($sp)) {
                    fail('Člověk neexistuje.');
                }
                meta_set('super_person_id', (string) max(0, $sp));
            }
            $newPw = null;
            if (isset($in['password']) && trim((string) $in['password']) !== '') {
                $pw = trim((string) $in['password']);
                if (!check_password((string) ($in['current_password'] ?? ''))) {
                    login_failed();
                    fail('Současné hlavní heslo nesedí.', 403);
                }
                if ($err = super_password_error($pw)) {
                    fail($err);
                }
                $_SESSION['sv'] = super_set_password($pw);   // ostatní přihlášení superadmina přestanou platit, tohle zůstane
                $newPw = true;
            }
            out(['ok' => true, 'discord_id' => super_discord_id(), 'person_id' => super_person_id(), 'password_in_app' => super_password_hash() !== '', 'password_changed' => $newPw === true]);

        /* ---------------- Vedoucí s osobním heslem (jen superadmin) ---------------- */
        case 'leaders':
            out(['ok' => true, 'leaders' => leaders_list(), 'defaults' => LEADER_DEFAULT_GREETINGS]);

        case 'leader_save':
            $greeting = trim((string) preg_replace('/[\x00-\x1f\x7f]+/u', ' ', (string) ($in['greeting'] ?? '')));
            $greeting = mb_substr($greeting, 0, LEADER_GREETING_MAX);
            if (empty($in['id'])) {
                $person = get_person((int) ($in['person_id'] ?? 0));
                if (!$person || $person['category_id'] !== null && !get_category((int) $person['category_id'])) {
                    fail('Člověk neexistuje.');
                }
                if ($person['category_id'] !== null) {
                    fail('Vedoucím může být jen člověk ze společného seznamu (ne ten, co je jen v jedné kategorii).');
                }
                if (leader_for_person((int) $person['id'])) {
                    fail('Tenhle člověk už je vedoucí.');
                }
                $pw = trim((string) ($in['password'] ?? ''));
                if ($err = leader_password_error($pw, 0, 'check_password')) {
                    fail($err);
                }
                $pdo->prepare('INSERT INTO leaders (person_id, greeting, created_at, pw_ver) VALUES (?, ?, ?, ?)')
                    ->execute([(int) $person['id'], $greeting, now_iso(), bin2hex(random_bytes(8))]);
                $lid = (int) $pdo->lastInsertId();
                if ($pw !== '') {
                    leader_set_password($lid, $pw);
                }
                out(['ok' => true, 'id' => $lid, 'password' => $pw, 'leaders' => leaders_list()]);
            }
            $lid = (int) $in['id'];
            if (!get_leader($lid)) {
                fail('Vedoucí neexistuje.', 404);
            }
            $pdo->prepare('UPDATE leaders SET greeting = ? WHERE id = ?')->execute([$greeting, $lid]);
            out(['ok' => true, 'leaders' => leaders_list()]);

        case 'leader_password':
            $lid = (int) ($in['id'] ?? 0);
            if (!get_leader($lid)) {
                fail('Vedoucí neexistuje.', 404);
            }
            $pw = trim((string) ($in['password'] ?? ''));
            if ($err = leader_password_error($pw, $lid, 'check_password')) {
                fail($err);
            }
            leader_set_password($lid, $pw);   // vedoucího to na všech zařízeních odhlásí
            out(['ok' => true, 'password' => $pw, 'leaders' => leaders_list()]);

        case 'leader_delete':
            $lid = (int) ($in['id'] ?? 0);
            if (!get_leader($lid)) {
                fail('Vedoucí neexistuje.', 404);
            }
            $pdo->prepare('DELETE FROM leaders WHERE id = ?')->execute([$lid]);   // člověk v seznamu lidí zůstává
            cal_feed_remove('leader:' . $lid);   // jeho odběry kalendáře přestanou platit
            try {
                gme_unlink('leader:' . $lid, true);   // jeho propojený Google kalendář se smaže a povolení zruší (když to jde)
            } catch (Throwable $e) {
                error_log('ukolnicek gme_unlink: ' . $e->getMessage());
            }
            out(['ok' => true, 'leaders' => leaders_list()]);

        /* ---------------- Osobní účty praktikantů (jen superadmin) ---------------- */
        case 'pa_list':
            out(['ok' => true, 'accounts' => prak_accounts_list(), 'shared' => praktikant_password() !== '']);

        case 'pa_save':
            $name = clean_text(preg_replace('/\s+/u', ' ', (string) ($in['name'] ?? '')), PRAK_NAME_MAX);
            if ($name === '') {
                fail('Praktikant potřebuje jméno.');
            }
            $aid = (int) ($in['id'] ?? 0);
            $dup = $pdo->prepare('SELECT 1 FROM prak_accounts WHERE name = ? COLLATE NOCASE AND id <> ?');
            $dup->execute([$name, $aid]);
            if ($dup->fetchColumn()) {
                fail('Praktikant se jménem „' . $name . '“ už existuje.');
            }
            if ($aid > 0) {
                if (!get_prak_account($aid)) {
                    fail('Praktikant neexistuje.', 404);
                }
                $pdo->prepare('UPDATE prak_accounts SET name = ? WHERE id = ?')->execute([$name, $aid]);
                out(['ok' => true, 'id' => $aid, 'accounts' => prak_accounts_list()]);
            }
            $pw = trim((string) ($in['password'] ?? ''));
            if ($err = prak_password_error($pw, 0, 'check_password')) {
                fail($err);
            }
            $pdo->prepare('INSERT INTO prak_accounts (name, created_at, pw_ver) VALUES (?, ?, ?)')->execute([$name, now_iso(), bin2hex(random_bytes(8))]);
            $aid = (int) $pdo->lastInsertId();
            if ($pw !== '') {
                prak_set_password($aid, $pw);
            }
            out(['ok' => true, 'id' => $aid, 'password' => $pw, 'accounts' => prak_accounts_list()]);

        case 'pa_password':
            $aid = (int) ($in['id'] ?? 0);
            if (!get_prak_account($aid)) {
                fail('Praktikant neexistuje.', 404);
            }
            $pw = trim((string) ($in['password'] ?? ''));
            if ($err = prak_password_error($pw, $aid, 'check_password')) {
                fail($err);
            }
            prak_set_password($aid, $pw);   // praktikanta to na všech zařízeních odhlásí
            praktikant_reset_if_off();
            out(['ok' => true, 'password' => $pw, 'accounts' => prak_accounts_list()]);

        case 'pa_delete':
            $aid = (int) ($in['id'] ?? 0);
            if (!get_prak_account($aid)) {
                fail('Praktikant neexistuje.', 404);
            }
            $pdo->prepare('DELETE FROM prak_accounts WHERE id = ?')->execute([$aid]);
            praktikant_reset_if_off();
            out(['ok' => true, 'accounts' => prak_accounts_list()]);

        /* ---------------- Statistiky ---------------- */
        case 'stats':
            out(fetch_stats());

        /* ---------------- Hromadné promazání (jen správce, s hlavním heslem) ---------------- */
        case 'data_reset':
            $scope = (string) ($in['scope'] ?? '');
            if (!in_array($scope, ['stats', 'done', 'all'], true)) {
                fail('Neznámý rozsah promazání.');
            }
            if (login_throttled()) {
                fail('Příliš mnoho nesprávných pokusů. Zkus to za pár minut.', 429);
            }
            if ((string) cfg('password', '') === '') {
                fail('Hlavní heslo není v config.php nastavené, proto ho nejde ověřit.', 400);
            }
            if (!check_password((string) ($in['password'] ?? ''))) {
                login_failed();
                sleep(1);
                fail('Špatné hlavní heslo. Nic se nesmazalo.', 403);
            }
            out(['ok' => true] + data_reset($scope));

        /* ---------------- Test Discordu ---------------- */
        case 'discord_test':
            $kind = (string) ($in['kind'] ?? '');
            if ($kind === 'channel') {
                [$ok, $err] = discord_post_channel('🧪 Test z úkolníčku – kanál je správně nastaven.');
            } elseif ($kind === 'dm') {
                $p = get_person((int) ($in['person_id'] ?? 0));
                if (!$p || $p['discord_id'] === '') {
                    fail('Člověk nemá vyplněné Discord ID.');
                }
                [$ok, $err] = discord_post_dm($p['discord_id'], '🧪 Test z úkolníčku – tahle zpráva ti chodí správně.');
            } else {
                fail('Neznámý typ testu.');
            }
            out($ok ? ['ok' => true] : ['error' => $err ?: 'Odeslání selhalo.'], $ok ? 200 : 502);

        default:
            fail('Neznámá akce.', 404);
    }
} catch (Throwable $e) {
    if (isset($pdo) && $pdo->inTransaction()) {
        $pdo->rollBack();
    }
    error_log('ukolnicek: ' . $e->getMessage());
    fail('Chyba serveru: ' . mb_substr(preg_replace('/\s+/', ' ', $e->getMessage()), 0, 160), 500);
}
