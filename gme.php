<?php
/**
 * Úkolníček – propojení s vlastním Google účtem (jedním tlačítkem).
 *
 * Vedoucí v okně „Kalendář“ klikne na „Propojit s Google účtem“, přihlásí se u Googlu a povolí úkolníčku jediné: vytvořit
 * si v jeho kalendářích jeden vlastní kalendář „Moje smrtolajny (zmrT)“ a spravovat v něm události (scope calendar.app.created;
 * ostatní kalendáře ani události úkolník nevidí). Do kalendáře se pak sám zapisují jeho nehotové úkoly se smrtolajnou
 * (hlavní pachatel i spolupachatel), mění se při změně úkolu a mažou, když je úkol hotový. V telefonu se kalendář objeví sám.
 *
 * Potřebuje „OAuth klienta“ z Google Cloud (google_oauth_client_id / google_oauth_client_secret v config.php, postup je v README).
 * Přihlášení probíhá v prohlížeči člověka (callback google.php), takže Cloudflare Access se tu obcházet nemusí.
 * Trvalé povolení (refresh token) leží v databázi v tabulce gme_accounts (databáze je z webu zavřená).
 */
require_once __DIR__ . '/gcal.php';

const GME_SCOPE   = 'openid email https://www.googleapis.com/auth/calendar.app.created';
const GME_MAX_OPS = 25;    // nejvíc zápisů do Googlu při jednom průchodu (zbytek dojde příště)
const GME_CAL_NAME = 'Moje smrtolajny (zmrT)';

/* ------------------------------------------------------------------ */
/*  Nastavení                                                          */
/* ------------------------------------------------------------------ */

/** @return array{0:string,1:string} [client_id, client_secret] */
function gme_client(): array
{
    return [trim((string) cfg('google_oauth_client_id', '')), trim((string) cfg('google_oauth_client_secret', ''))];
}

function gme_ready(): bool
{
    [$id, $sec] = gme_client();
    return $id !== '' && $sec !== '' && function_exists('curl_init');
}

/** Adresa, kam Google po přihlášení vrací prohlížeč (musí být v Google Cloud mezi „Authorized redirect URIs“). */
function gme_redirect_uri(): string
{
    $u = trim((string) cfg('google_oauth_redirect', ''));
    return $u !== '' ? $u : app_base_url() . '/google.php';
}

function gme_auth_endpoint(): string
{
    return (string) cfg('google_auth_url', 'https://accounts.google.com/o/oauth2/v2/auth');
}

function gme_row(string $account): ?array
{
    $st = db()->prepare('SELECT * FROM gme_accounts WHERE account = ?');
    $st->execute([$account]);
    return $st->fetch() ?: null;
}

/** Adresa, na kterou se člověk přesměruje k přihlášení u Googlu. Stav (state) se pamatuje v relaci a platí 15 minut. */
function gme_start_url(string $account): string
{
    $tok = bin2hex(random_bytes(16));
    $_SESSION['gme_state'] = ['t' => $tok, 'a' => $account, 'exp' => time() + 900];
    [$id] = gme_client();
    return gme_auth_endpoint() . '?' . http_build_query([
        'client_id' => $id, 'redirect_uri' => gme_redirect_uri(), 'response_type' => 'code', 'scope' => GME_SCOPE,
        'access_type' => 'offline', 'prompt' => 'select_account consent', 'include_granted_scopes' => 'false', 'state' => $tok,
    ], '', '&', PHP_QUERY_RFC3986);
}

/* ------------------------------------------------------------------ */
/*  Tokeny                                                             */
/* ------------------------------------------------------------------ */

/** Požadavek na token endpoint s údaji OAuth klienta. Vrací ['code','body','error']. */
function gme_token_request(array $form): array
{
    [$id, $sec] = gme_client();
    return gcal_curl('POST', gcal_token_url(), null, [], $form + ['client_id' => $id, 'client_secret' => $sec]);
}

function gme_oauth_reason(array $r): string
{
    if ($r['code'] === 0) {
        return 'Nepodařilo se spojit s Googlem' . ($r['error'] ? ' (' . $r['error'] . ')' : '') . '.';
    }
    $b   = is_array($r['body']) ? $r['body'] : [];
    $why = trim((string) ($b['error_description'] ?? $b['error'] ?? ''));
    return 'Google odpověděl chybou' . ($why !== '' ? ' (' . $why . ')' : ' HTTP ' . $r['code']) . '.';
}

/** Přístupový token účtu (platí hodinu, pamatuje se v databázi). Vrací [token | null, chyba, nutné propojit znovu]. */
function gme_access(array &$row, bool $fresh = false): array
{
    if (!$fresh && $row['access_token'] !== '' && (int) $row['access_exp'] > time() + 120) {
        return [(string) $row['access_token'], '', false];
    }
    if ($row['refresh_token'] === '') {
        return [null, 'Propojení s Google účtem je neúplné. Propoj znovu.', true];
    }
    $r = gme_token_request(['grant_type' => 'refresh_token', 'refresh_token' => (string) $row['refresh_token']]);
    if ($r['code'] === 200 && is_array($r['body']) && !empty($r['body']['access_token'])) {
        $row['access_token'] = (string) $r['body']['access_token'];
        $row['access_exp']   = time() + max(300, (int) ($r['body']['expires_in'] ?? 3600));
        db()->prepare('UPDATE gme_accounts SET access_token = ?, access_exp = ? WHERE account = ?')->execute([$row['access_token'], $row['access_exp'], $row['account']]);
        return [$row['access_token'], '', false];
    }
    $err = is_array($r['body']) ? (string) ($r['body']['error'] ?? '') : '';
    if (in_array($r['code'], [400, 401], true) && ($err === 'invalid_grant' || $err === 'unauthorized_client' || $err === 'invalid_client')) {
        return [null, 'Google propojení odmítl (vypršelo, nebo jsi úkolníčku přístup odebral:a). Propoj účet znovu.', true];
    }
    return [null, gme_oauth_reason($r), false];
}

/** Volání Google Calendar API jménem člověka. Při 401 se jednou zkusí nový token. Vrací jako gcal_curl (+ 'auth', 'relink'). */
function gme_call(array &$row, string $method, string $path, ?array $body = null, array $query = []): array
{
    $r = ['code' => 0, 'body' => null, 'error' => ''];
    for ($try = 0; $try < 2; $try++) {
        [$tok, $err, $relink] = gme_access($row, $try > 0);
        if (!$tok) {
            return ['code' => 0, 'body' => null, 'error' => $err, 'auth' => true, 'relink' => $relink];
        }
        $r = gcal_curl($method, gcal_api_base() . $path . ($query ? '?' . http_build_query($query) : ''), $body, ['Authorization: Bearer ' . $tok]);
        if ($r['code'] !== 401) {
            break;
        }
    }
    return $r;
}

function gme_error_text(array $r): string
{
    if (!empty($r['auth']) || $r['code'] === 0) {
        return $r['error'] !== '' ? (string) $r['error'] : 'Nepodařilo se spojit s Googlem.';
    }
    $e      = (is_array($r['body']) && is_array($r['body']['error'] ?? null)) ? $r['body']['error'] : [];
    $reason = (string) (($e['errors'][0]['reason'] ?? '') ?: ($e['status'] ?? ''));
    $msg    = trim((string) ($e['message'] ?? ''));
    $tail   = $msg !== '' ? ' (Google: ' . $msg . ')' : '';
    if ($reason === 'accessNotConfigured' || stripos($msg, 'has not been used') !== false || stripos($msg, 'is disabled') !== false) {
        return 'V projektu Google Cloud není zapnuté Google Calendar API (Rozhraní API a služby → Knihovna → Google Calendar API → Povolit).' . $tail;
    }
    if ($r['code'] === 429 || ($r['code'] === 403 && in_array($reason, ['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded'], true))) {
        return 'Google chvíli nepřijímá další požadavky, zkusí se to znovu.' . $tail;
    }
    if ($r['code'] === 403) {
        return 'Google úkolníčku zakázal práci s kalendářem. Zkus účet odpojit a propojit znovu.' . $tail;
    }
    return 'Google odpověděl chybou HTTP ' . $r['code'] . '.' . $tail;
}

/* ------------------------------------------------------------------ */
/*  Propojení a odpojení                                               */
/* ------------------------------------------------------------------ */

/** E-mail z id_tokenu (token přišel přímo od Googlu přes TLS, podpis se proto neověřuje). */
function gme_id_token_email(string $jwt): string
{
    $parts = explode('.', $jwt);
    if (count($parts) < 2) {
        return '';
    }
    $j = json_decode((string) base64_decode(strtr($parts[1], '-_', '+/')), true);
    return is_array($j) ? mb_substr((string) ($j['email'] ?? ''), 0, 200) : '';
}

/**
 * Dokončí propojení: vymění kód za tokeny, vytvoří (nebo znovu použije) kalendář, uloží a hned srovná události.
 * Vrací [ok, chyba].
 */
function gme_connect(string $account, string $code): array
{
    if (!gme_ready()) {
        return [false, 'Propojení s Google účtem není zapnuté (chybí OAuth klient v config.php).'];
    }
    $r = gme_token_request(['grant_type' => 'authorization_code', 'code' => $code, 'redirect_uri' => gme_redirect_uri()]);
    if ($r['code'] !== 200 || !is_array($r['body']) || empty($r['body']['access_token'])) {
        return [false, 'Google propojení nepřijal. ' . gme_oauth_reason($r)];
    }
    $b   = $r['body'];
    $old = gme_row($account);
    $refresh = (string) ($b['refresh_token'] ?? ($old['refresh_token'] ?? ''));
    if ($refresh === '') {
        return [false, 'Google nedal trvalé povolení. Na myaccount.google.com/permissions odeber úkolníčku přístup a zkus propojení znovu.'];
    }
    if (isset($b['scope']) && strpos((string) $b['scope'], 'calendar.app.created') === false) {
        return [false, 'Nepovolil:a jsi úkolníčku práci s kalendářem. Zkus to znovu a zaškrtni všechna povolení.'];
    }
    $row = ['account' => $account, 'refresh_token' => $refresh, 'access_token' => (string) $b['access_token'],
        'access_exp' => time() + max(300, (int) ($b['expires_in'] ?? 3600)), 'calendar_id' => (string) ($old['calendar_id'] ?? '')];
    // Kalendář, který už z dřívějška máme a v Googlu pořád existuje, se použije znovu (jinak by přibývaly další).
    if ($row['calendar_id'] !== '') {
        $c = gme_call($row, 'GET', '/calendars/' . rawurlencode($row['calendar_id']));
        if ($c['code'] !== 200) {
            $row['calendar_id'] = '';
        }
    }
    if ($row['calendar_id'] === '') {
        $c = gme_call($row, 'POST', '/calendars', [
            'summary' => GME_CAL_NAME, 'timeZone' => tz()->getName(),
            'description' => 'Moje smrtolajny z úkolníčku zmrT. Událostmi hýbe úkolník sám, ruční úpravy se při další změně úkolu přepíšou.',
        ]);
        if ($c['code'] !== 200 || !is_array($c['body']) || empty($c['body']['id'])) {
            return [false, 'Kalendář se v tvém Google účtu nepodařilo vytvořit. ' . gme_error_text($c)];
        }
        $row['calendar_id'] = (string) $c['body']['id'];
        db()->prepare('DELETE FROM gme_events WHERE account = ?')->execute([$account]);   // nový kalendář je prázdný
    }
    $email = gme_id_token_email((string) ($b['id_token'] ?? ''));
    $pdo = db();
    $pdo->prepare('DELETE FROM gme_accounts WHERE account = ?')->execute([$account]);   // (bez UPSERTu: starší SQLite ho nezná)
    $pdo->prepare('INSERT INTO gme_accounts (account, email, refresh_token, access_token, access_exp, calendar_id, created_at, needs_relink, last_error, retry_after, fingerprint, reconcile_date)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, \'\', 0, \'\', \'\')')
        ->execute([$account, $email, $refresh, $row['access_token'], $row['access_exp'], $row['calendar_id'], now_iso()]);
    gme_sync_account($account, true);
    return [true, ''];
}

/**
 * Odpojí účet: volitelně smaže kalendář z Googlu, zruší povolení a smaže záznamy.
 * Vrací chybu (kalendář se nepodařilo smazat), nebo ''.
 */
function gme_unlink(string $account, bool $purge): string
{
    $row = gme_row($account);
    if (!$row) {
        return '';
    }
    $err = '';
    if ($purge && $row['calendar_id'] !== '' && !$row['needs_relink']) {
        $r = gme_call($row, 'DELETE', '/calendars/' . rawurlencode($row['calendar_id']));
        if (!in_array($r['code'], [200, 204, 404, 410], true)) {
            $err = 'Kalendář se v Googlu nepodařilo smazat (' . gme_error_text($r) . '). Smaž ho ručně v Google Kalendáři.';
        }
    }
    if ($row['refresh_token'] !== '') {   // zrušení povolení v Googlu; když selže, nevadí, záznam se smaže tak jako tak
        try {
            gcal_curl('POST', (string) cfg('google_revoke_url', 'https://oauth2.googleapis.com/revoke'), null, [], ['token' => $row['refresh_token']]);
        } catch (Throwable $e) {
            error_log('ukolnicek google revoke: ' . $e->getMessage());
        }
    }
    $pdo = db();
    $pdo->prepare('DELETE FROM gme_events WHERE account = ?')->execute([$account]);
    $pdo->prepare('DELETE FROM gme_accounts WHERE account = ?')->execute([$account]);
    return $err;
}

/* ------------------------------------------------------------------ */
/*  Co se do kalendáře zapisuje                                        */
/* ------------------------------------------------------------------ */

/** Tělo události: celodenní, průhledná; červeně s 🚩 u red flagu. */
function gme_event_body(array $t, string $account): array
{
    $d0   = new DateTimeImmutable($t['due_date'] . ' 00:00:00', tz());
    [$start, $end] = cal_event_times($t, $d0);
    $body = [
        'summary'            => ((int) $t['red_flag'] === 1 ? '🚩 ' : '') . $t['title'],
        'description'        => implode("\n", task_cal_lines($t)),
        'start'              => $start,
        'end'                => $end,
        'transparency'       => 'transparent',
        'extendedProperties' => ['private' => ['zmrt' => gcal_instance(), 'task' => (string) $t['id'], 'acct' => $account]],
    ];
    if ((int) $t['red_flag'] === 1) {
        $body['colorId'] = '11';
    }
    return $body;
}

/** @return array<int,array{body:array,hash:string}> úkol → co v kalendáři má být (stejný výběr úkolů jako u odběru „moje smrtolajny“) */
function gme_wanted(string $account): array
{
    $out = [];
    foreach (cal_feed_tasks(['account' => $account]) as $t) {
        $b = gme_event_body($t, $account);
        $out[(int) $t['id']] = ['body' => $b, 'hash' => md5(json_encode($b, JSON_UNESCAPED_UNICODE))];
    }
    return $out;
}

function gme_lock(bool $wait)
{
    db();
    $f = @fopen(__DIR__ . '/data/gme.lock', 'c');
    if (!$f) {
        return null;
    }
    $end = microtime(true) + ($wait ? 25 : 0);
    do {
        if (flock($f, LOCK_EX | LOCK_NB)) {
            return $f;
        }
        usleep(150000);
    } while (microtime(true) < $end);
    fclose($f);
    return null;
}

function gme_set_error(string $account, string $msg, int $retryIn, bool $relink = false): void
{
    db()->prepare('UPDATE gme_accounts SET last_error = ?, last_error_at = ?, retry_after = ?, needs_relink = ? WHERE account = ?')
        ->execute([$msg, now_iso(), time() + $retryIn, $relink ? 1 : 0, $account]);
}

/**
 * Srovná kalendář jednoho účtu s jeho úkoly: chybějící události vloží, změněné opraví, nepotřebné smaže.
 * Když se od posledního úspěšného srovnání nic nezměnilo (otisk úkolů), do Googlu se vůbec nevolá; jednou denně (a při ručním
 * srovnání) se navíc projdou události v Googlu, takže ruční smazání události v kalendáři se opraví.
 * Vrací null (nic k dělání / odklad po chybě / zaneprázdněno), nebo ['added','updated','deleted','left','error'].
 */
function gme_sync_account(string $account, bool $force = false): ?array
{
    $row = gme_row($account);
    if (!$row || $row['needs_relink'] || $row['calendar_id'] === '') {
        return null;
    }
    if (!$force && time() < (int) $row['retry_after']) {
        return null;
    }
    $wanted = gme_wanted($account);
    $fp     = md5(json_encode(array_map(fn($w) => $w['hash'], $wanted)) . '|' . $row['calendar_id']);
    $today  = (new DateTimeImmutable('today', tz()))->format('Y-m-d');
    $recon  = $force || $row['reconcile_date'] !== $today;
    if (!$force && !$recon && $fp === $row['fingerprint']) {
        return null;
    }
    $lock = gme_lock($force);
    if (!$lock) {
        return null;   // právě běží jiný zápis; otisk se neuložil, takže příští průchod srovná znovu
    }
    try {
        $row  = gme_row($account) ?: $row;
        $pdo  = db();
        $cal  = (string) $row['calendar_id'];
        $stat = ['added' => 0, 'updated' => 0, 'deleted' => 0, 'left' => 0, 'error' => ''];
        $cap  = $force ? 300 : GME_MAX_OPS;
        $ops  = 0;
        $map  = [];
        $st   = $pdo->prepare('SELECT task_id, event_id, hash FROM gme_events WHERE account = ?');
        $st->execute([$account]);
        foreach ($st->fetchAll() as $m) {
            $map[(int) $m['task_id']] = ['event_id' => (string) $m['event_id'], 'hash' => (string) $m['hash']];
        }
        $fail = function (array $r) use ($account, &$stat): array {
            if ($r['code'] === 404) {   // kalendář už v Googlu není (někdo ho smazal): bez nového propojení nemá smysl zkoušet dál
                $r['relink'] = true;
                $r['body']   = ['error' => ['message' => '', 'errors' => [['reason' => 'calendarGone']]]];
                $stat['error'] = 'Kalendář „' . GME_CAL_NAME . '“ už v tvém Google účtu není (nejspíš jsi ho smazal:a). Propoj účet znovu a úkolník založí nový.';
                gme_set_error($account, $stat['error'], 86400, true);
                return $stat;
            }
            $stat['error'] = gme_error_text($r);
            gme_set_error($account, $stat['error'], !empty($r['relink']) ? 86400 : (($r['code'] === 429 || $r['code'] === 403) ? 900 : 300), !empty($r['relink']));
            return $stat;
        };
        // 1) Kontrola proti Googlu (jednou denně / ručně): události, které v kalendáři chybí, se vloží znovu; cizí (osiřelé) se smažou.
        if ($recon) {
            $ids = [];
            $page = '';
            $guard = 0;
            do {
                $q = ['privateExtendedProperty' => 'acct=' . $account, 'maxResults' => 250, 'showDeleted' => 'false', 'singleEvents' => 'true'];
                if ($page !== '') {
                    $q['pageToken'] = $page;
                }
                $r = gme_call($row, 'GET', gcal_events_path($cal), null, $q);
                if ($r['code'] !== 200 || !is_array($r['body'])) {
                    return $fail($r);
                }
                foreach ((array) ($r['body']['items'] ?? []) as $ev) {
                    $props = $ev['extendedProperties']['private'] ?? [];
                    if (($props['zmrt'] ?? '') === gcal_instance() && !empty($ev['id'])) {
                        $ids[(string) $ev['id']] = (int) ($props['task'] ?? 0);
                    }
                }
                $page = (string) ($r['body']['nextPageToken'] ?? '');
            } while ($page !== '' && ++$guard < 20);
            $known = array_column($map, 'event_id');
            foreach ($ids as $eid => $tid) {
                if (!in_array($eid, $known, true) && $ops < $cap) {
                    $d = gme_call($row, 'DELETE', gcal_events_path($cal, $eid));
                    if (!in_array($d['code'], [200, 204, 404, 410], true)) {
                        return $fail($d);
                    }
                    $ops++;
                    $stat['deleted']++;
                }
            }
            foreach ($map as $tid => $m) {
                if (!isset($ids[$m['event_id']])) {   // v Googlu už není: vloží se znovu
                    $pdo->prepare('DELETE FROM gme_events WHERE account = ? AND task_id = ?')->execute([$account, $tid]);
                    unset($map[$tid]);
                }
            }
        }
        // 2) Smazat to, co už nemá v kalendáři být.
        foreach ($map as $tid => $m) {
            if (isset($wanted[$tid])) {
                continue;
            }
            if ($ops >= $cap) {
                $stat['left']++;
                continue;
            }
            $d = gme_call($row, 'DELETE', gcal_events_path($cal, $m['event_id']));
            if (!in_array($d['code'], [200, 204, 404, 410], true)) {
                return $fail($d);
            }
            $ops++;
            $stat['deleted']++;
            $pdo->prepare('DELETE FROM gme_events WHERE account = ? AND task_id = ?')->execute([$account, $tid]);
        }
        // 3) Vložit nové a opravit změněné.
        foreach ($wanted as $tid => $w) {
            $m = $map[$tid] ?? null;
            if ($m && $m['hash'] === $w['hash']) {
                continue;
            }
            if ($ops >= $cap) {
                $stat['left']++;
                continue;
            }
            $done = false;
            if ($m) {
                // PATCH slučuje vnořené objekty: při přechodu z celodenní události na událost s časem (a zpět) se musí starý tvar výslovně zrušit
                $pb = $w['body'];
                foreach (['start', 'end'] as $k) {
                    $pb[$k] = isset($pb[$k]['dateTime']) ? $pb[$k] + ['date' => null] : $pb[$k] + ['dateTime' => null, 'timeZone' => null];
                }
                $u = gme_call($row, 'PATCH', gcal_events_path($cal, $m['event_id']), $pb);
                if ($u['code'] === 200) {
                    $done = true;
                    $stat['updated']++;
                    $pdo->prepare('UPDATE gme_events SET hash = ?, synced_at = ? WHERE account = ? AND task_id = ?')->execute([$w['hash'], now_iso(), $account, $tid]);
                } elseif (!in_array($u['code'], [404, 410], true)) {
                    return $fail($u);
                }
                $ops++;
            }
            if (!$done) {   // nová, nebo ji někdo v Googlu smazal: vložit
                $ins = gme_call($row, 'POST', gcal_events_path($cal), $w['body']);
                if ($ins['code'] !== 200 || !is_array($ins['body']) || empty($ins['body']['id'])) {
                    return $fail($ins);
                }
                $ops++;
                $stat['added']++;
                $pdo->prepare('INSERT OR REPLACE INTO gme_events (account, task_id, event_id, hash, synced_at) VALUES (?, ?, ?, ?, ?)')
                    ->execute([$account, $tid, (string) $ins['body']['id'], $w['hash'], now_iso()]);
            }
        }
        // Hotovo: otisk se uloží jen tehdy, když se stihlo všechno (jinak se příště pokračuje).
        $pdo->prepare('UPDATE gme_accounts SET last_ok = ?, last_error = \'\', last_error_at = NULL, retry_after = 0, fingerprint = ?, reconcile_date = ? WHERE account = ?')
            ->execute([now_iso(), $stat['left'] > 0 ? '' : $fp, $recon && $stat['left'] === 0 ? $today : $row['reconcile_date'], $account]);
        return $stat;
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

/** Srovná kalendáře všech propojených účtů (volá cron a po změnách úkolníček sám). Vrací počet účtů, kde se něco změnilo. */
function gme_sync_all(): int
{
    if (!gme_ready()) {
        return 0;
    }
    $n = 0;
    foreach (db()->query("SELECT account FROM gme_accounts WHERE refresh_token <> '' AND needs_relink = 0 AND calendar_id <> ''")->fetchAll(PDO::FETCH_COLUMN) as $acc) {
        try {
            $r = gme_sync_account((string) $acc);
            if ($r && ($r['added'] || $r['updated'] || $r['deleted'])) {
                $n++;
            }
        } catch (Throwable $e) {
            error_log('ukolnicek google kalendář (' . $acc . '): ' . $e->getMessage());
        }
    }
    return $n;
}

/** Stav pro okno „Kalendář“. */
function gme_status(string $account): array
{
    $out = ['ready' => gme_ready(), 'linked' => false, 'redirect' => gme_redirect_uri()];
    $row = gme_row($account);
    if (!$row) {
        return $out;
    }
    $cnt = db()->prepare('SELECT COUNT(*) FROM gme_events WHERE account = ?');
    $cnt->execute([$account]);
    return array_merge($out, [
        'linked' => true, 'email' => (string) $row['email'], 'needs_relink' => (bool) $row['needs_relink'], 'calendar' => $row['calendar_id'] !== '',
        'events' => (int) $cnt->fetchColumn(), 'wanted' => count(cal_feed_tasks(['account' => $account])),
        'last_ok' => $row['last_ok'], 'error' => (string) $row['last_error'], 'error_at' => $row['last_error_at'],
        'linked_at' => $row['created_at'],
    ]);
}
