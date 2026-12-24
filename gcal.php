<?php
/**
 * Úkolníček – společný kalendář red flag: zápis do EXISTUJÍCÍHO Google Kalendáře.
 *
 * Superadmin zadá adresu (ID) kalendáře a klíč účtu služby (okno „Kalendář“ v patičce). Úkolník pak sám do toho kalendáře
 * zapisuje všechny nehotové úkoly označené red flag, které mají smrtolajnu (události na celý den, červené, s 🚩),
 * mění je, když se úkol změní, a maže, když je úkol hotový, smazaný, bez red flagu nebo v kategorii vyřešené / smazané.
 * Vedoucí si nic nevolí – kalendář je jeden pro všechny a kdo ho má nasdílený (to si řídíš v Googlu), ten ho vidí.
 *
 * Jak: účet služby (Google Cloud) se podepisuje klíčem z JSON souboru (JWT, RS256) a volá Google Calendar API.
 * Klíč leží v data/google-klic.json (složka data/ je z webu zavřená, soubor má práva 600).
 * Do kalendáře se zapisují jen události, které tam úkolník sám vložil (poznají se podle skryté značky v události);
 * ostatní události v kalendáři nikdy nemění ani nemaže.
 */
require_once __DIR__ . '/lib.php';

const GCAL_SCOPE   = 'https://www.googleapis.com/auth/calendar.events';
const GCAL_MAX_OPS = 15;   // nejvíc zápisů do Googlu při jednom průchodu kolečka (zbytek dojde příště)

/* ------------------------------------------------------------------ */
/*  Nastavení a klíč                                                   */
/* ------------------------------------------------------------------ */

function gcal_key_path(): string
{
    return __DIR__ . '/data/google-klic.json';
}

function gcal_api_base(): string
{
    return rtrim((string) cfg('google_api_base', 'https://www.googleapis.com/calendar/v3'), '/');
}

function gcal_token_url(): string
{
    return (string) cfg('google_token_url', 'https://oauth2.googleapis.com/token');
}

function gcal_calendar_id(): string
{
    return meta_get('gcal_calendar_id', '');
}

function gcal_enabled(): bool
{
    return meta_get('gcal_enabled', '0') === '1' && gcal_calendar_id() !== '' && is_file(gcal_key_path());
}

/** Značka, kterou mají události vložené tímhle úkolníkem (aby se nikdy nesahalo na cizí události v kalendáři). */
function gcal_instance(): string
{
    $i = meta_get('gcal_instance', '');
    if ($i === '') {
        $i = bin2hex(random_bytes(6));
        meta_set('gcal_instance', $i);
    }
    return $i;
}

/** Zkontroluje obsah JSON souboru s klíčem účtu služby. Vrací [pole klíče | null, chyba]. */
function gcal_key_check(string $json): array
{
    $k = json_decode(trim($json), true);
    if (!is_array($k) || ($k['type'] ?? '') !== 'service_account' || !is_string($k['client_email'] ?? null)
        || strpos($k['client_email'], '@') === false || !is_string($k['private_key'] ?? null)) {
        return [null, 'Tohle není klíč účtu služby. Vlož celý obsah staženého souboru .json (je v něm "type": "service_account", "client_email" a "private_key").'];
    }
    if (!function_exists('openssl_pkey_get_private') || !@openssl_pkey_get_private($k['private_key'])) {
        return [null, 'Soukromý klíč v souboru je poškozený (nebo na serveru chybí rozšíření openssl). Stáhni z Googlu nový klíč a vlož ho celý.'];
    }
    return [['client_email' => $k['client_email'], 'private_key' => $k['private_key'], 'project_id' => (string) ($k['project_id'] ?? '')], ''];
}

function gcal_key_load(): ?array
{
    $p = gcal_key_path();
    if (!is_file($p)) {
        return null;
    }
    [$k] = gcal_key_check((string) @file_get_contents($p));
    return $k;
}

/**
 * Z toho, co člověk vloží (ID, adresa z nastavení kalendáře, odkaz na sdílení), vytáhne ID kalendáře.
 * Vrací [id, chyba].
 */
function gcal_parse_calendar_id(string $s): array
{
    $s = trim($s);
    if ($s === '') {
        return ['', 'Zadej adresu (ID) kalendáře.'];
    }
    if (preg_match('#^https?://#i', $s)) {
        if (preg_match('#/calendar/(?:u/\d+/)?ical/([^/?\#]+)/#i', $s, $m)) {   // „tajná adresa ve formátu iCal“ – tajná část se nikam neukládá
            $s = rawurldecode($m[1]);
        } else {
            $q = [];
            parse_str((string) parse_url($s, PHP_URL_QUERY), $q);
            if (!empty($q['src']) && is_string($q['src'])) {
                $s = $q['src'];
            } elseif (!empty($q['cid']) && is_string($q['cid'])) {
                $dec = base64_decode(strtr($q['cid'], '-_', '+/'), true);
                $s   = $dec !== false ? $dec : '';
            } else {
                $s = '';
            }
        }
    }
    $s = trim($s);
    if ($s === '' || !preg_match('/^[^\s@\/]+@[^\s@\/]+$/', $s) || mb_strlen($s) > 200) {
        return ['', 'Tohle nevypadá jako adresa (ID) kalendáře. Najdeš ji v nastavení kalendáře v Googlu v části „Integrace kalendáře“, vypadá třeba takhle: abc123@group.calendar.google.com.'];
    }
    return [$s, ''];
}

/* ------------------------------------------------------------------ */
/*  Komunikace s Googlem                                               */
/* ------------------------------------------------------------------ */

function gcal_b64url(string $s): string
{
    return rtrim(strtr(base64_encode($s), '+/', '-_'), '=');
}

/** Jeden HTTP požadavek. $form = pole pro application/x-www-form-urlencoded, jinak $body jako JSON. */
function gcal_curl(string $method, string $url, ?array $body, array $headers = [], ?array $form = null): array
{
    $ch   = curl_init($url);
    $opts = [
        CURLOPT_CUSTOMREQUEST  => $method,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT        => 10,
        CURLOPT_CONNECTTIMEOUT => 5,
        CURLOPT_HTTPHEADER     => array_merge(['User-Agent: ukolnicek-zmrt/1.0', 'Accept: application/json'], $headers),
    ];
    if ($form !== null) {
        $opts[CURLOPT_POSTFIELDS] = http_build_query($form);
    } elseif ($body !== null) {
        $opts[CURLOPT_POSTFIELDS]  = json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $opts[CURLOPT_HTTPHEADER][] = 'Content-Type: application/json';
    } elseif ($method !== 'GET') {
        $opts[CURLOPT_HTTPHEADER][] = 'Content-Length: 0';
    }
    curl_setopt_array($ch, $opts);
    $resp = curl_exec($ch);
    $err  = curl_error($ch);
    $code = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);
    return ['code' => $code, 'body' => ($resp === false || $resp === '') ? null : json_decode((string) $resp, true), 'error' => $err];
}

/** Přístupový token (platí hodinu, pamatuje se). Vrací [token | null, chyba]. */
function gcal_token(array $key, bool $fresh = false): array
{
    $c = json_decode(meta_get('gcal_token', ''), true);
    if (!$fresh && is_array($c) && ($c['em'] ?? '') === $key['client_email'] && (int) ($c['exp'] ?? 0) > time() + 120 && !empty($c['t'])) {
        return [(string) $c['t'], ''];
    }
    $now = time();
    $url = gcal_token_url();
    $jwt = gcal_b64url(json_encode(['alg' => 'RS256', 'typ' => 'JWT']))
        . '.' . gcal_b64url(json_encode(['iss' => $key['client_email'], 'scope' => GCAL_SCOPE, 'aud' => $url, 'iat' => $now, 'exp' => $now + 3600]));
    $sig = '';
    if (!@openssl_sign($jwt, $sig, $key['private_key'], OPENSSL_ALGO_SHA256)) {
        return [null, 'Klíč účtu služby se nepodařilo použít k podpisu.'];
    }
    $r = gcal_curl('POST', $url, null, [], ['grant_type' => 'urn:ietf:params:oauth:grant-type:jwt-bearer', 'assertion' => $jwt . '.' . gcal_b64url($sig)]);
    if ($r['code'] !== 200 || !is_array($r['body']) || empty($r['body']['access_token'])) {
        if ($r['code'] === 0) {
            return [null, 'Nepodařilo se spojit s Googlem' . ($r['error'] ? ' (' . $r['error'] . ')' : '') . '.'];
        }
        $why = is_array($r['body']) ? trim((string) ($r['body']['error_description'] ?? $r['body']['error'] ?? '')) : '';
        return [null, 'Google klíč účtu služby nepřijal' . ($why !== '' ? ' (' . $why . ')' : ' (HTTP ' . $r['code'] . ')') . '. Zkontroluj, že klíč nebyl v Googlu smazán, a případně vytvoř a vlož nový.'];
    }
    meta_set('gcal_token', json_encode(['t' => (string) $r['body']['access_token'], 'exp' => $now + max(300, (int) ($r['body']['expires_in'] ?? 3600)), 'em' => $key['client_email']]));
    return [(string) $r['body']['access_token'], ''];
}

/** Volání Google Calendar API s přihlášením účtem služby; při 401 se jednou zkusí nový token. */
function gcal_call(string $method, string $path, ?array $body = null, array $query = [], ?array $key = null): array
{
    $key = $key ?: gcal_key_load();
    if (!$key) {
        return ['code' => 0, 'body' => null, 'error' => 'Chybí klíč účtu služby.'];
    }
    $r = ['code' => 0, 'body' => null, 'error' => ''];
    for ($try = 0; $try < 2; $try++) {
        [$tok, $err] = gcal_token($key, $try > 0);
        if (!$tok) {
            return ['code' => 0, 'body' => null, 'error' => $err, 'auth' => true];
        }
        $r = gcal_curl($method, gcal_api_base() . $path . ($query ? '?' . http_build_query($query) : ''), $body, ['Authorization: Bearer ' . $tok]);
        if ($r['code'] !== 401) {
            break;
        }
    }
    return $r;
}

function gcal_events_path(string $calId, string $eventId = ''): string
{
    return '/calendars/' . rawurlencode($calId) . '/events' . ($eventId !== '' ? '/' . rawurlencode($eventId) : '');
}

/** Srozumitelné vysvětlení chyby z Googlu (česky). */
function gcal_error_text(array $r, ?array $key = null): string
{
    if (!empty($r['auth']) || $r['code'] === 0) {
        return $r['error'] !== '' ? (string) $r['error'] : 'Nepodařilo se spojit s Googlem.';
    }
    $key    = $key ?: gcal_key_load();
    $email  = $key ? $key['client_email'] : 'účet služby';
    $e      = (is_array($r['body']) && is_array($r['body']['error'] ?? null)) ? $r['body']['error'] : [];
    $reason = (string) (($e['errors'][0]['reason'] ?? '') ?: ($e['status'] ?? ''));
    $msg    = trim((string) ($e['message'] ?? ''));
    $tail   = $msg !== '' ? ' (Google: ' . $msg . ')' : '';
    if ($r['code'] === 404) {
        return 'Kalendář s touhle adresou jsem nenašel. Zkontroluj adresu a to, že je kalendář nasdílený účtu ' . $email . '.';
    }
    if ($reason === 'accessNotConfigured' || stripos($msg, 'has not been used') !== false || stripos($msg, 'is disabled') !== false) {
        return 'V projektu Google Cloud není zapnuté Google Calendar API. Zapni ho (Rozhraní API a služby → Knihovna → Google Calendar API → Povolit).' . $tail;
    }
    if ($r['code'] === 403 && in_array($reason, ['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded', 'RESOURCE_EXHAUSTED'], true)) {
        return 'Google chvíli nepřijímá další požadavky, zkusí se to znovu.' . $tail;
    }
    if ($r['code'] === 403) {
        return 'Účet ' . $email . ' nemá v kalendáři právo upravovat události. V Google Kalendáři v nastavení kalendáře → „Sdílet s konkrétními lidmi“ mu dej oprávnění „Provádění změn událostí“.' . $tail;
    }
    if ($r['code'] === 429) {
        return 'Google chvíli nepřijímá další požadavky, zkusí se to znovu.' . $tail;
    }
    return 'Google odpověděl chybou HTTP ' . $r['code'] . '.' . $tail;
}

/* ------------------------------------------------------------------ */
/*  Co se do kalendáře zapisuje                                        */
/* ------------------------------------------------------------------ */

/** Úkoly pro společný kalendář: nehotové, nesmazané, red flag, se smrtolajnou, mimo vyřešené a smazané kategorie. */
function gcal_wanted_ids(): array
{
    return array_map('intval', db()->query('SELECT t.id FROM tasks t WHERE t.deleted_at IS NULL AND t.completed_at IS NULL AND t.due_date IS NOT NULL AND t.red_flag = 1
        AND t.category_id NOT IN (SELECT id FROM categories WHERE solved = 1 OR deleted_at IS NOT NULL) ORDER BY t.due_date, t.id')->fetchAll(PDO::FETCH_COLUMN));
}

/** Tělo události pro Google Calendar API. */
function gcal_event_body(array $t): array
{
    $d0 = new DateTimeImmutable($t['due_date'] . ' 00:00:00', tz());
    [$start, $end] = cal_event_times($t, $d0);
    return [
        'summary'            => '🚩 ' . $t['title'],
        'description'        => implode("\n", task_cal_lines($t)),
        'start'              => $start,
        'end'                => $end,
        'transparency'       => 'transparent',
        'colorId'            => '11',   // rajčatová červená
        'extendedProperties' => ['private' => ['zmrt' => gcal_instance(), 'task' => (string) $t['id']]],
    ];
}

/** Zámek proti dvěma souběžným zápisům do kalendáře (jinak by vznikly dvojité události). */
function gcal_lock(bool $wait)
{
    db();
    $f = @fopen(__DIR__ . '/data/gcal.lock', 'c');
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

function gcal_unlock($f): void
{
    if ($f) {
        flock($f, LOCK_UN);
        fclose($f);
    }
}

function gcal_set_error(string $msg, int $retryIn): void
{
    meta_set('gcal_last_error', $msg);
    meta_set('gcal_last_error_at', now_iso());
    meta_set('gcal_retry_after', (string) (time() + $retryIn));
}

/**
 * Srovná kalendář s úkoly: chybějící události vloží, změněné opraví, nepotřebné smaže.
 * $force = ručně (ignoruje odklad po chybě, dělá víc zápisů a projde i události v Googlu).
 * Vrací null (vypnuto / zaneprázdněno / odklad), nebo ['added','updated','deleted','left','error'].
 */
function gcal_sync(bool $force = false): ?array
{
    if (!gcal_enabled()) {
        return null;
    }
    if (!$force && time() < (int) meta_get('gcal_retry_after', '0')) {
        return null;
    }
    $lock = gcal_lock($force);
    if (!$lock) {
        meta_set('gcal_dirty', '1');   // právě běží jiný zápis, který o téhle změně možná neví: ten si po sobě projde kalendář ještě jednou
        return null;
    }
    try {
        $stat = null;
        for ($i = 0; $i < 3; $i++) {
            meta_set('gcal_dirty', '0');
            $stat = gcal_sync_locked($force);
            if ($stat['error'] !== '' || meta_get('gcal_dirty', '0') !== '1') {
                break;
            }
        }
        return $stat;
    } finally {
        gcal_unlock($lock);
    }
}

function gcal_sync_locked(bool $force): array
{
    $pdo   = db();
    $cal   = gcal_calendar_id();
    $key   = gcal_key_load();
    $stat  = ['added' => 0, 'updated' => 0, 'deleted' => 0, 'left' => 0, 'error' => ''];
    if (!$key) {
        $stat['error'] = 'Chybí nebo je poškozený klíč účtu služby.';
        gcal_set_error($stat['error'], 900);
        return $stat;
    }
    $maxOps   = $force ? 60 : GCAL_MAX_OPS;
    $deadline = microtime(true) + ($force ? 45 : 30);
    $ops      = 0;

    $map = [];
    foreach ($pdo->query('SELECT task_id, event_id, hash FROM gcal_events')->fetchAll() as $row) {
        $map[(int) $row['task_id']] = ['event' => (string) $row['event_id'], 'hash' => (string) $row['hash']];
    }

    // Jednou za den (a při ručním spuštění) se projdou události v Googlu: ty, které tam úkolník vložil a už je nezná, se smažou,
    // a události, které někdo v kalendáři smazal ručně, se vloží znovu.
    $today     = (new DateTimeImmutable('now', tz()))->format('Y-m-d');
    $reconcile = $force || meta_get('gcal_reconcile_date', '') !== $today;
    $orphans   = [];
    if ($reconcile) {
        $remote = [];
        $page   = '';
        for ($i = 0; $i < 10; $i++) {
            $q = ['maxResults' => 250, 'showDeleted' => 'false', 'privateExtendedProperty' => 'zmrt=' . gcal_instance(), 'fields' => 'items(id,status),nextPageToken'];
            if ($page !== '') {
                $q['pageToken'] = $page;
            }
            $r = gcal_call('GET', gcal_events_path($cal), null, $q, $key);
            if ($r['code'] !== 200 || !is_array($r['body'])) {
                $stat['error'] = gcal_error_text($r, $key);
                gcal_set_error($stat['error'], in_array($r['code'], [403, 404], true) ? 900 : 300);
                return $stat;
            }
            foreach ((array) ($r['body']['items'] ?? []) as $ev) {
                if (($ev['status'] ?? '') !== 'cancelled' && !empty($ev['id'])) {
                    $remote[(string) $ev['id']] = true;
                }
            }
            $page = (string) ($r['body']['nextPageToken'] ?? '');
            if ($page === '') {
                break;
            }
        }
        $known = [];
        foreach ($map as $m) {
            $known[$m['event']] = true;
        }
        $orphans = array_values(array_diff(array_keys($remote), array_keys($known)));
        foreach ($map as $tid => $m) {
            if (!isset($remote[$m['event']])) {
                $map[$tid]['hash'] = '';   // v kalendáři chybí → znovu vložit
                $map[$tid]['gone'] = true;
            }
        }
    }

    $wanted = [];
    foreach (gcal_wanted_ids() as $id) {
        if ($t = get_task($id)) {
            $body       = gcal_event_body($t);
            $wanted[$id] = ['body' => $body, 'hash' => md5(json_encode($body, JSON_UNESCAPED_UNICODE))];
        }
    }

    $fail = function (array $r) use (&$stat, $key) {
        $stat['error'] = gcal_error_text($r, $key);
        gcal_set_error($stat['error'], in_array($r['code'], [403, 404], true) ? 900 : 300);
    };
    $budget = function () use (&$ops, $maxOps, $deadline): bool {
        return $ops < $maxOps && microtime(true) < $deadline;
    };
    $setMap = $pdo->prepare('INSERT OR REPLACE INTO gcal_events (task_id, event_id, hash, synced_at) VALUES (?, ?, ?, ?)');
    $delMap = $pdo->prepare('DELETE FROM gcal_events WHERE task_id = ?');

    // 1) smazat události úkolů, které už v kalendáři být nemají
    foreach ($map as $tid => $m) {
        if (isset($wanted[$tid])) {
            continue;
        }
        if (!$budget()) {
            $stat['left']++;
            continue;
        }
        $ops++;
        $r = empty($m['gone']) ? gcal_call('DELETE', gcal_events_path($cal, $m['event']), null, [], $key) : ['code' => 204];
        if (in_array($r['code'], [200, 204, 404, 410], true)) {
            $delMap->execute([$tid]);
            $stat['deleted']++;
        } else {
            $fail($r);
            return $stat;
        }
    }
    // 2) vložit nové a opravit změněné
    foreach ($wanted as $tid => $w) {
        $m = $map[$tid] ?? null;
        if ($m && $m['hash'] === $w['hash']) {
            continue;
        }
        if (!$budget()) {
            $stat['left']++;
            continue;
        }
        $ops++;
        if ($m && empty($m['gone'])) {
            $r = gcal_call('PUT', gcal_events_path($cal, $m['event']), $w['body'], [], $key);
            if (in_array($r['code'], [404, 410], true)) {   // v kalendáři mezitím zmizela → vloží se znovu
                $m = null;
            } elseif ($r['code'] === 200) {
                $setMap->execute([$tid, $m['event'], $w['hash'], now_iso()]);
                $stat['updated']++;
                continue;
            } else {
                $fail($r);
                return $stat;
            }
        }
        $r = gcal_call('POST', gcal_events_path($cal), $w['body'], [], $key);
        if ($r['code'] === 200 && is_array($r['body']) && !empty($r['body']['id'])) {
            $setMap->execute([$tid, (string) $r['body']['id'], $w['hash'], now_iso()]);
            $stat['added']++;
        } else {
            $fail($r);
            return $stat;
        }
    }
    // 3) smazat osiřelé události (vložené tímhle úkolníkem, ale už je nezná – třeba po obnově databáze ze zálohy)
    foreach ($orphans as $eid) {
        if (!$budget()) {
            $stat['left']++;
            continue;
        }
        $ops++;
        $r = gcal_call('DELETE', gcal_events_path($cal, $eid), null, [], $key);
        if (in_array($r['code'], [200, 204, 404, 410], true)) {
            $stat['deleted']++;
        } else {
            $fail($r);
            return $stat;
        }
    }

    meta_set('gcal_last_error', '');
    meta_set('gcal_retry_after', '0');
    meta_set('gcal_last_ok', now_iso());
    if ($reconcile && $stat['left'] === 0) {
        meta_set('gcal_reconcile_date', $today);
    }
    return $stat;
}

/* ------------------------------------------------------------------ */
/*  Napojení a odpojení (volá api.php, jen superadmin)                 */
/* ------------------------------------------------------------------ */

/** Stav pro okno „Kalendář“. */
function gcal_status(bool $full): array
{
    $on  = gcal_enabled();
    $out = ['enabled' => $on];
    if (!$full || !$on) {
        return $out;
    }
    $key = gcal_key_load();
    return $out + [
        'calendar_id' => gcal_calendar_id(),
        'account'     => $key ? $key['client_email'] : '',
        'wanted'      => count(gcal_wanted_ids()),
        'synced'      => (int) db()->query('SELECT COUNT(*) FROM gcal_events')->fetchColumn(),
        'last_ok'     => meta_get('gcal_last_ok', '') ?: null,
        'error'       => meta_get('gcal_last_error', '') ?: null,
        'error_at'    => meta_get('gcal_last_error_at', '') ?: null,
    ];
}

/**
 * Napojí kalendář: ověří adresu a klíč (vloží a hned smaže zkušební událost) a potom provede první srovnání.
 * $keyJson prázdné = ponechá se uložený klíč (jen se mění adresa). Vrací [ok, chyba].
 */
function gcal_connect(string $address, string $keyJson): array
{
    [$cal, $err] = gcal_parse_calendar_id($address);
    if ($err !== '') {
        return [false, $err];
    }
    $oldKeyRaw = is_file(gcal_key_path()) ? (string) @file_get_contents(gcal_key_path()) : null;
    if (trim($keyJson) !== '') {
        [$key, $err] = gcal_key_check($keyJson);
        if (!$key) {
            return [false, $err];
        }
    } else {
        $key = gcal_key_load();
        if (!$key) {
            return [false, 'Vlož klíč účtu služby (obsah staženého souboru .json).'];
        }
    }
    $lock = gcal_lock(true);
    if (!$lock) {
        return [false, 'Právě probíhá jiný zápis do kalendáře, zkus to za chvilku.'];
    }
    try {
        $oldCal = gcal_calendar_id();
        $r = gcal_call('GET', gcal_events_path($cal), null, ['maxResults' => 1, 'fields' => 'items(id)'], $key);
        if ($r['code'] !== 200) {
            return [false, gcal_error_text($r, $key)];
        }
        $d  = (new DateTimeImmutable('now', tz()))->format('Y-m-d');
        $d2 = (new DateTimeImmutable('now', tz()))->modify('+1 day')->format('Y-m-d');
        $r  = gcal_call('POST', gcal_events_path($cal), ['summary' => 'zmrT: zkouška spojení (smaže se hned)', 'start' => ['date' => $d], 'end' => ['date' => $d2], 'transparency' => 'transparent'], [], $key);
        if ($r['code'] !== 200 || !is_array($r['body']) || empty($r['body']['id'])) {
            return [false, gcal_error_text($r, $key)];
        }
        gcal_call('DELETE', gcal_events_path($cal, (string) $r['body']['id']), null, [], $key);

        // klíč se uloží až po úspěšné zkoušce
        if (trim($keyJson) !== '') {
            $tmp = gcal_key_path() . '.tmp';
            if (@file_put_contents($tmp, json_encode(['type' => 'service_account'] + $key, JSON_UNESCAPED_SLASHES)) === false || !@rename($tmp, gcal_key_path())) {
                return [false, 'Klíč se nepodařilo uložit do složky data/ (zkontroluj práva k zápisu).'];
            }
            @chmod(gcal_key_path(), 0600);
        }
        if ($oldCal !== '' && $oldCal !== $cal) {   // jiný kalendář: z původního se uklidí události, které tam úkolník vložil
            gcal_purge_locked($oldCal, $oldKeyRaw !== null ? (gcal_key_check($oldKeyRaw)[0] ?: $key) : $key);
        }
        meta_set('gcal_calendar_id', $cal);
        meta_set('gcal_enabled', '1');
        meta_set('gcal_last_error', '');
        meta_set('gcal_retry_after', '0');
        meta_set('gcal_reconcile_date', '');
        gcal_instance();
    } finally {
        gcal_unlock($lock);
    }
    gcal_sync(true);
    return [true, ''];
}

/** Smaže z kalendáře události, které tam úkolník vložil (podle seznamu v databázi i podle značky v Googlu). Vrací počet, které zůstaly. */
function gcal_purge_locked(string $cal, array $key): int
{
    $pdo      = db();
    $ids      = [];
    foreach ($pdo->query('SELECT event_id FROM gcal_events')->fetchAll(PDO::FETCH_COLUMN) as $e) {
        $ids[(string) $e] = true;
    }
    $page = '';
    for ($i = 0; $i < 10; $i++) {
        $q = ['maxResults' => 250, 'showDeleted' => 'false', 'privateExtendedProperty' => 'zmrt=' . gcal_instance(), 'fields' => 'items(id),nextPageToken'];
        if ($page !== '') {
            $q['pageToken'] = $page;
        }
        $r = gcal_call('GET', gcal_events_path($cal), null, $q, $key);
        if ($r['code'] !== 200 || !is_array($r['body'])) {
            break;
        }
        foreach ((array) ($r['body']['items'] ?? []) as $ev) {
            if (!empty($ev['id'])) {
                $ids[(string) $ev['id']] = true;
            }
        }
        $page = (string) ($r['body']['nextPageToken'] ?? '');
        if ($page === '') {
            break;
        }
    }
    $left     = 0;
    $deadline = microtime(true) + 45;
    foreach (array_keys($ids) as $eid) {
        if (microtime(true) > $deadline) {
            $left++;
            continue;
        }
        $r = gcal_call('DELETE', gcal_events_path($cal, $eid), null, [], $key);
        if (!in_array($r['code'], [200, 204, 404, 410], true)) {
            $left++;
        }
    }
    $pdo->exec('DELETE FROM gcal_events');
    return $left;
}

/** Odpojí kalendář (a smaže uložený klíč). $purge = smazat z kalendáře i události, které tam úkolník vložil. Vrací počet událostí, které se smazat nepovedlo. */
function gcal_disconnect(bool $purge): int
{
    $lock = gcal_lock(true);
    $left = 0;
    try {
        $cal = gcal_calendar_id();
        $key = gcal_key_load();
        if ($purge && $cal !== '' && $key) {
            $left = gcal_purge_locked($cal, $key);
        } else {
            db()->exec('DELETE FROM gcal_events');
        }
        meta_set('gcal_enabled', '0');
        meta_set('gcal_calendar_id', '');
        meta_set('gcal_token', '');
        meta_set('gcal_last_error', '');
        meta_set('gcal_retry_after', '0');
        meta_set('gcal_last_ok', '');
        meta_set('gcal_reconcile_date', '');
        if (is_file(gcal_key_path())) {
            @unlink(gcal_key_path());
        }
    } finally {
        gcal_unlock($lock);
    }
    return $left;
}
