<?php
/**
 * Úkolníček – kolo 10: tlačítka „Hotovo“ / „Znovu otevřít“ ve zprávách na Discordu a jejich obsluha, připomenutí „čeká na někoho“,
 * týdenní přehled „co hoří“, měsíční záloha do společného kanálu a zprávy o akcích, hromadném zadání a předání agendy.
 * Načítá se z notify.php (funkce odtud volají queue_message a spol. až za běhu, takže na pořadí načtení nezáleží).
 */

const DC_SELECT_MAX = 25;   // nejvíc možností ve výběru (limit Discordu)

/* ------------------------------------------------------------------ */
/*  Tlačítka a výběry ve zprávách                                      */
/* ------------------------------------------------------------------ */

/** Tlačítka se do zpráv dávají jen tehdy, když je v config.php veřejný klíč aplikace z Discord Developer Portalu (jinak by po kliknutí hlásila chybu). */
function dc_buttons_on(): bool
{
    return (bool) cfg('discord_buttons', true)
        && trim((string) cfg('discord_public_key', '')) !== ''
        && function_exists('sodium_crypto_sign_verify_detached');
}

/** Adresa úkolu (bez <> kolem), nebo '' když není nastavená base_url. */
function task_url(int $id): string
{
    $base = rtrim((string) cfg('base_url', ''), '/');
    return $base === '' ? '' : $base . '/#task-' . $id;
}

function dc_row(array $components): array
{
    return ['type' => 1, 'components' => array_values($components)];
}

function dc_btn_done(int $id): array
{
    return ['type' => 2, 'style' => 3, 'label' => 'Hotovo', 'emoji' => ['name' => '✅'], 'custom_id' => 'zd:' . $id];
}

function dc_btn_reopen(int $id): array
{
    return ['type' => 2, 'style' => 2, 'label' => 'Znovu otevřít', 'emoji' => ['name' => '↩️'], 'custom_id' => 'zr:' . $id];
}

function dc_btn_link(string $url, string $label = 'Otevřít'): array
{
    return ['type' => 2, 'style' => 5, 'label' => $label, 'url' => $url];
}

/**
 * Tlačítka pod zprávou o jednom úkolu: nehotový → „Hotovo“, splněný → „Znovu otevřít“ (+ odkaz na úkol, když je znám).
 * $done = jak je úkol po akci, o které zpráva je (null = podle záznamu).
 */
function dc_task_components(array $task, ?bool $done = null): ?array
{
    $done = $done ?? ($task['completed_at'] !== null);
    $id   = (int) $task['id'];
    $btn  = [$done ? dc_btn_reopen($id) : dc_btn_done($id)];
    if (($u = task_url($id)) !== '') {
        $btn[] = dc_btn_link($u);
    }
    return [dc_row($btn)];
}

function dc_option(array $t, bool $done = false): array
{
    $meta = [];
    if ($t['due_date'] ?? null) {
        $meta[] = 'smrtolajna ' . fmt_date($t['due_date']);
    }
    if ($done) {
        $meta[] = 'hotovo';
    }
    $o = ['label' => mb_substr(trim((string) $t['title']), 0, 100) ?: '(bez názvu)', 'value' => (string) (int) $t['id']];
    if ($meta) {
        $o['description'] = mb_substr(implode(' · ', $meta), 0, 100);
    }
    return $o;
}

function dc_select_row(string $customId, string $placeholder, array $options): array
{
    return dc_row([['type' => 3, 'custom_id' => $customId, 'placeholder' => $placeholder, 'min_values' => 1, 'max_values' => 1,
        'options' => array_slice(array_values($options), 0, DC_SELECT_MAX)]]);
}

/** Výběr „Hotovo: vyber úkol…“ pro zprávu, která vypisuje víc úkolů. Jen nehotové úkoly; bez nich null. */
function dc_select_done(array $ids): ?array
{
    $opts = [];
    $st   = db()->prepare('SELECT id, title, due_date FROM tasks WHERE id = ? AND completed_at IS NULL AND deleted_at IS NULL');
    foreach (array_slice(array_values(array_unique(array_map('intval', $ids))), 0, DC_SELECT_MAX) as $id) {
        $st->execute([$id]);
        if ($t = $st->fetch()) {
            $opts[] = dc_option($t);
        }
        $st->closeCursor();
    }
    return $opts ? [dc_select_row('zdl', '✅ Hotovo: vyber úkol…', $opts)] : null;
}

/* ------------------------------------------------------------------ */
/*  Splnění / vrácení úkolu (API i tlačítka na Discordu)                */
/* ------------------------------------------------------------------ */

/**
 * Splní úkol nebo ho vrátí mezi nehotové, včetně všeho, co k tomu patří (historie, statistiky, opakování, zprávy na Discord).
 * $actor = jméno toho, kdo to udělal (do zprávy o vrácení); $by = jméno, které se uvede ve zprávě do kanálu u splnění (tlačítko na Discordu).
 * Vrací ['changed' => bool, 'personal' => [], 'next' => ?array, 'task' => úkol].
 */
function task_set_done(int $id, bool $done, string $actor, ?string $by = null, string $why = ''): array
{
    // Celé splnění je jedna transakce: na pomalém hostingu by desítky samostatných zápisů (každý s vlastním fsync) trvaly
    // sekundy a Discord, který čeká na odpověď na kliknutí jen 3 sekundy, by hlásil „Aplikace neodpověděla včas“.
    $pdo = db();
    $pdo->beginTransaction();
    try {
        $res = task_set_done_work($id, $done, $actor, $by, $why);
    } catch (Throwable $e) {
        $pdo->rollBack();
        throw $e;
    }
    $pdo->commit();
    return $res;
}

/**
 * Odkud přišla změna, kterou se právě provádí: ['kind' => app|queue|discord|'', 'short' => krátce do zprávy, 'note' => do historie úkolu].
 * Zdroj nastavuje api.php (aplikace nebo fronta změn z offline režimu, s údaji o zařízení) a obsluha tlačítek na Discordu.
 * Když si někdo stěžuje na „vrácení, které nikdo neudělal“, v historii úkolu a ve zprávě je vidět, odkud a kdy to přišlo.
 */
function change_source(): array
{
    return $GLOBALS['ZMRT_SRC'] ?? ['kind' => '', 'short' => '', 'note' => ''];
}

/** Zařízení z hlavičky User-Agent, jen hrubě („Android, Chrome“): aby šlo v historii poznat, z kterého zařízení změna přišla. */
function client_label(string $ua): string
{
    $os = '';
    foreach (['iPhone' => 'iPhone', 'iPad' => 'iPad', 'Android' => 'Android', 'Windows' => 'Windows', 'Macintosh' => 'Mac', 'CrOS' => 'Chromebook', 'Linux' => 'Linux'] as $k => $v) {
        if (stripos($ua, $k) !== false) {
            $os = $v;
            break;
        }
    }
    $br = '';
    foreach (['Edg/' => 'Edge', 'OPR/' => 'Opera', 'SamsungBrowser' => 'Samsung Internet', 'Firefox/' => 'Firefox', 'FxiOS' => 'Firefox', 'CriOS' => 'Chrome', 'Chrome/' => 'Chrome', 'Safari/' => 'Safari'] as $k => $v) {
        if (strpos($ua, $k) !== false) {
            $br = $v;
            break;
        }
    }
    return implode(', ', array_filter([$os, $br]));
}

/** Nastaví zdroj změn podle požadavku na api.php (X-Queued-At posílá jen offline fronta, a to čas, kdy změnu člověk zadal). */
function set_change_source_from_request(): void
{
    $dev = client_label((string) ($_SERVER['HTTP_USER_AGENT'] ?? ''));
    $q   = trim((string) ($_SERVER['HTTP_X_QUEUED_AT'] ?? ''));
    if ($q !== '' && preg_match('/^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)/', $q, $m)) {
        $at = fmt_dt_cz($m[1] . ' ' . $m[2]);
        $GLOBALS['ZMRT_SRC'] = [
            'kind'  => 'queue',
            'short' => 'z fronty offline změn (zadáno ' . $at . ')',
            'note'  => ' (z fronty offline změn, zadáno ' . $at . ($dev !== '' ? '; ' . $dev : '') . ')',
        ];
        return;
    }
    $GLOBALS['ZMRT_SRC'] = [
        'kind'  => 'app',
        'short' => 'z aplikace' . ($dev !== '' ? ' (' . $dev . ')' : ''),
        'note'  => $dev !== '' ? ' (z aplikace: ' . $dev . ')' : ' (z aplikace)',
    ];
}

function task_set_done_work(int $id, bool $done, string $actor, ?string $by = null, string $why = ''): array
{
    $task = get_task($id);
    if (!$task) {
        return ['changed' => false, 'personal' => [], 'next' => null, 'task' => null];
    }
    if ($done === ($task['completed_at'] !== null)) {
        return ['changed' => false, 'personal' => [], 'next' => null, 'task' => $task];
    }
    $src = change_source();
    if ($why === '') {
        $why = $src['note'];
    }
    db()->prepare("UPDATE tasks SET completed_at = ?, updated_at = ?, in_progress = 0, waiting_for = '', waiting_until = NULL, waiting_notified = 0 WHERE id = ?")
        ->execute([$done ? now_iso() : null, now_iso(), $id]);
    task_log($id, $done ? 'done' : 'reopen', $done ? 'splněno' . $why : 'znovu otevřeno (vráceno mezi nehotové)' . $why);
    $personal = [];
    $next     = null;
    if ($done) {
        notify_done($task, $by);
        // Opakovaný úkol: hned se vyrobí další (jiná smrtolajna, stejné řešitele, odkazy a podúkoly bez odškrtnutí).
        try {
            $nid = spawn_recurrence(get_task($id) ?: $task);
            if ($nid) {
                $nt = get_task($nid);
                cover_reminders($nt);
                notify_recurring($task, $nt);
                $next = ['id' => $nid, 'due_date' => $nt['due_date']];
            }
        } catch (Throwable $e) {
            error_log('ukolnicek opakování: ' . $e->getMessage());
        }
        // Každý úkol se do celkového počtu započítá jednou (a zapíše do historie pro statistiky);
        // každá další stovka celkem i každá padesátka jednotlivce se oslaví.
        try {
            $counted = count_completion($id);
            if ($counted !== null) {
                if ($counted['milestone']) {
                    notify_milestone($counted['total']);
                }
                foreach ($counted['personal'] as $pm) {
                    if ($pm['big']) {
                        notify_personal_big($pm['person_id'], $pm['n']);   // každá pětistovka i před všemi na Discordu
                    }
                }
                $personal = $counted['personal'];
            }
        } catch (Throwable $e) {
            error_log('ukolnicek milestone: ' . $e->getMessage());   // úkol je splněný, oslava nesmí shodit odpověď
        }
    } else {
        // Vrácení na nehotový: úkol se odebere i ze statistik a z celkového počtu (znovu se započítá, až se zase splní).
        try {
            uncount_completion($id);
        } catch (Throwable $e) {
            error_log('ukolnicek uncount: ' . $e->getMessage());
        }
        try {
            unspawn_recurrence(get_task($id) ?: $task);   // nedotčená další smrtolajna z opakování se zase smaže
        } catch (Throwable $e) {
            error_log('ukolnicek opakování zpět: ' . $e->getMessage());
        }
        // Splněný úkol se zase otevřel: dá se vědět na Discordu (kanál i soukromé zprávy řešitelů).
        try {
            $prevAt = (string) $task['completed_at'];
            $how    = fmt_dt_cz(now_iso()) . ($prevAt !== '' ? ' · splněno ' . fmt_dt_cz($prevAt) : '') . ($src['short'] !== '' ? ' · ' . $src['short'] : '');
            notify_reopened(get_task($id) ?: $task, $actor, $how);
        } catch (Throwable $e) {
            error_log('ukolnicek znovuotevření: ' . $e->getMessage());
        }
    }
    return ['changed' => true, 'personal' => $personal, 'next' => $next, 'task' => $task];
}

/* ------------------------------------------------------------------ */
/*  Obsluha kliknutí (Discord Interactions)                             */
/* ------------------------------------------------------------------ */

/**
 * Proč podpis požadavku nesedí (česky, pro okno Discord); '' = podpis je v pořádku.
 * Discord občas posílá schválně i požadavky s chybným podpisem, aby ověřil, že je aplikace odmítá: ty se v deníku ukážou jako „podpis“.
 */
function dc_signature_problem(string $body, string $sigHex, string $timestamp): string
{
    $pub = trim((string) cfg('discord_public_key', ''));
    if ($pub === '') {
        return 'v config.php chybí discord_public_key';
    }
    if (!function_exists('sodium_crypto_sign_verify_detached')) {
        return 'PHP nemá rozšíření sodium';
    }
    if ($sigHex === '' || $timestamp === '') {
        return 'požadavek nemá podpis od Discordu (někdo otevřel adresu ručně)';
    }
    if (!ctype_xdigit($pub) || strlen($pub) !== 64) {
        return 'discord_public_key nemá správný tvar (64 znaků 0–9 a a–f)';
    }
    if (!ctype_xdigit($sigHex) || strlen($sigHex) !== 128) {
        return 'podpis má nesprávný tvar';
    }
    // Příliš starý požadavek (zachycený a poslaný znovu) se nebere.
    if (!ctype_digit($timestamp) || abs(time() - (int) $timestamp) > 600) {
        return 'časová značka požadavku je stará (nebo má server špatně nastavený čas)';
    }
    try {
        if (sodium_crypto_sign_verify_detached((string) hex2bin($sigHex), $timestamp . $body, (string) hex2bin($pub))) {
            return '';
        }
    } catch (Throwable $e) {
        return 'podpis se nepodařilo ověřit (' . $e->getMessage() . ')';
    }
    return 'podpis nesedí s discord_public_key (je to klíč z téže aplikace, která posílá tlačítka?)';
}

/** Ověří podpis požadavku od Discordu (Ed25519 nad „časová značka + tělo“). */
function dc_verify_signature(string $body, string $sigHex, string $timestamp): bool
{
    return dc_signature_problem($body, $sigHex, $timestamp) === '';
}

/** Zapíše do deníku příchozí požadavek od Discordu (kind: ping, tlačítko, výběr, podpis, zkouška adresy). Drží se posledních 40. */
function dc_hit_log(string $kind, string $detail, int $ms, bool $ok): void
{
    $pdo = db();
    $pdo->prepare('INSERT INTO dc_hits (at, kind, detail, ms, ok) VALUES (?, ?, ?, ?, ?)')
        ->execute([now_iso(), $kind, mb_substr($detail, 0, 200), max(0, $ms), $ok ? 1 : 0]);
    $pdo->exec('DELETE FROM dc_hits WHERE id <= (SELECT MAX(id) FROM dc_hits) - 40');
}

/** Jeden požadavek zkoušky adresy: ['code', 'ms', 'err', 'body', 'loc', 'h' => hlavičky odpovědi malými písmeny]. */
function dc_probe_once(string $url, string $method, string $ua): array
{
    $ch  = curl_init($url);
    $opt = [
        CURLOPT_CUSTOMREQUEST  => $method,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HEADER         => true,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_TIMEOUT        => 8,
        CURLOPT_CONNECTTIMEOUT => 5,
        CURLOPT_HTTPHEADER     => ['Content-Type: application/json', 'User-Agent: ' . $ua, 'X-Zmrt-Probe: 1'],
    ];
    if ($method === 'POST') {
        $opt[CURLOPT_POSTFIELDS] = '{"type":1}';
    }
    curl_setopt_array($ch, $opt);
    $t0   = microtime(true);
    $resp = curl_exec($ch);
    $err  = curl_error($ch);
    $code = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    $hlen = (int) curl_getinfo($ch, CURLINFO_HEADER_SIZE);
    curl_close($ch);
    $r = ['code' => 0, 'ms' => (int) round((microtime(true) - $t0) * 1000), 'err' => $err, 'body' => '', 'loc' => '', 'h' => []];
    if ($resp === false) {
        return $r;
    }
    $r['code'] = $code;
    $head      = substr((string) $resp, 0, $hlen);
    $r['body'] = substr((string) $resp, $hlen);
    $blocks    = preg_split('/\r?\n\r?\n/', trim($head)) ?: [];   // při „100 Continue“ je hlaviček víc, platí poslední
    foreach (preg_split('/\r?\n/', (string) end($blocks)) ?: [] as $line) {
        if (strpos($line, ':') !== false) {
            [$k, $v] = explode(':', $line, 2);
            $r['h'][strtolower(trim($k))] = trim($v);
        }
    }
    $r['loc'] = (string) ($r['h']['location'] ?? '');
    return $r;
}

/** Krátký text z těla odpovědi (titulek stránky, jinak holý text bez skriptů a stylů). */
function dc_probe_text(string $body): string
{
    if (preg_match('~<title[^>]*>(.*?)</title>~is', $body, $m) && trim($m[1]) !== '') {
        $s = $m[1];
    } else {
        $s = strip_tags((string) preg_replace('~<(script|style)\b.*?</\1>~is', ' ', $body));
    }
    return mb_substr(trim((string) preg_replace('/\s+/', ' ', html_entity_decode($s, ENT_QUOTES | ENT_HTML5, 'UTF-8'))), 0, 140);
}

/** Z odpovědi 403 a podobných pozná, co ji nejspíš vyvolalo: 'challenge' (ověření „jsi člověk“), 'waf' (blokace pravidlem), 'plain' (holá odpověď). */
function dc_block_kind(array $r): string
{
    $cm = strtolower((string) ($r['h']['cf-mitigated'] ?? ''));
    $b  = (string) $r['body'];
    if (strpos($cm, 'challenge') !== false || preg_match('~Just a moment|challenge-platform|cf-chl|Checking your browser~i', $b)) {
        return 'challenge';
    }
    if (strpos($cm, 'block') !== false || preg_match('~Sorry, you have been blocked|Attention Required|(?:error code:?|Error)\s*10\d\d~i', $b)) {
        return 'waf';
    }
    return 'plain';
}

/** Jednořádkový popis odpovědi pro technický řádek („HTTP 403, server cloudflare, Ray ID …“). */
function dc_probe_line(string $label, array $r): string
{
    if ($r['code'] === 0) {
        return $label . ': bez odpovědi';
    }
    $bits = ['HTTP ' . $r['code']];
    if (!empty($r['h']['server'])) {
        $bits[] = 'server ' . mb_substr($r['h']['server'], 0, 30);
    }
    if (!empty($r['h']['cf-ray'])) {
        $bits[] = 'Ray ID ' . mb_substr($r['h']['cf-ray'], 0, 40);
    }
    if (!empty($r['h']['cf-mitigated'])) {
        $bits[] = 'cf-mitigated ' . mb_substr($r['h']['cf-mitigated'], 0, 20);
    }
    $txt = dc_probe_text((string) $r['body']);
    return $label . ': ' . implode(', ', $bits) . ($txt !== '' ? ' – „' . mb_substr($txt, 0, 90) . '“' : '');
}

/**
 * Zkouška z vlastního serveru: dosáhne se zvenku na discord.php? Pošle se tam požadavek bez podpisu a odpověď se vyloží.
 * Správně nastavený discord.php odpoví 401 „invalid request signature“; přesměrování na přihlášení nebo stránka Cloudflaru znamená,
 * že Discord se k němu nedostane (a kliknutí pak hlásí „Tato aplikace neodpověděla včas“).
 * Když se požadavek zastaví (403 a spol.), pošle se ještě GET (došel by se až k discord.php?) a POST s User-Agentem Discordu (nezastavuje se jen
 * podle našeho?), aby zpráva řekla, kde přesně se to láme. Zkouška běží z adresy hostingu, ne z Discordu: i to se v odpovědi říká.
 * Vrací ['ok' => bool, 'msg' => česky, 'detail' => technický řádek, 'ray' => Ray ID, 'ms' => int, 'http' => int].
 */
function dc_probe_endpoint(string $url): array
{
    $p    = dc_probe_once($url, 'POST', 'zmrt-probe');
    $ms   = $p['ms'];
    $code = $p['code'];
    $res  = fn(bool $ok, string $msg, string $detail = '') => ['ok' => $ok, 'ms' => $ms, 'http' => $code, 'msg' => $msg, 'detail' => $detail, 'ray' => (string) ($p['h']['cf-ray'] ?? '')];
    if ($code === 0) {
        return $res(false, 'Server se na vlastní veřejnou adresu nedovolal (' . $p['err'] . '). Z toho se nedá poznat, jestli se k ní dostane Discord: zkontroluj, že base_url v config.php je adresa dostupná z internetu.');
    }
    $head = $p['h'];
    $cf   = stripos((string) ($head['server'] ?? ''), 'cloudflare') !== false || isset($head['cf-ray']);
    $loc  = $p['loc'];
    $body = (string) $p['body'];
    $slow = $ms > 1500 ? " Odpověď ale trvala {$ms} ms a Discord čeká jen 3000 ms: server je pomalý, zkus to zopakovat a podívej se na časy v deníku níž." : '';
    if ($code === 401 && stripos($body, 'invalid request signature') !== false) {
        return $res($ms <= 1500, "discord.php je z internetu dostupný a poznal, že požadavek nemá správný podpis (to je správně). Odpověděl za {$ms} ms." . $slow);
    }
    if ($code >= 300 && $code < 400) {
        if (stripos($loc, 'cloudflareaccess.com') !== false || stripos($loc, '/cdn-cgi/access') !== false) {
            return $res(false, 'Cloudflare Access přesměrovává discord.php na přihlášení přes Google. Discord se přihlásit neumí, proto tlačítka hlásí „Tato aplikace neodpověděla včas“. V Zero Trust vytvoř pro cestu …/discord.php aplikaci s politikou, jejíž akce je Bypass (Include: Everyone).', dc_probe_line('POST', $p));
        }
        return $res(false, "Adresa discord.php přesměrovává jinam ({$loc}). Discord přesměrování nenásleduje: do base_url v config.php a do Developer Portalu patří konečná adresa (https, bez přesměrování).");
    }
    if ($code === 403 || ($cf && in_array($code, [401, 429, 503], true))) {
        $pu    = parse_url($url);
        $where = ($pu['host'] ?? '') . ($pu['path'] ?? '');
        $g     = dc_probe_once($url, 'GET', 'zmrt-probe');
        $d     = dc_probe_once($url, 'POST', 'Discord-Interactions/1.0 (+https://discord.com)');
        $reached = $g['code'] === 405 && stripos((string) $g['body'], 'Jen POST') !== false;   // GET došel až k discord.php
        $dOk     = $d['code'] === 401 && stripos((string) $d['body'], 'invalid request signature') !== false;
        $detail  = dc_probe_line('POST', $p) . "\n" . dc_probe_line('GET', $g) . "\n" . dc_probe_line('POST s User-Agentem Discordu', $d);
        $ray     = (string) ($head['cf-ray'] ?? '');
        $rayTxt  = $ray !== '' ? " (Ray ID {$ray})" : '';
        $where2  = 'V Cloudflare otevři Security → Events (dříve Firewall Events) a podle Ray ID' . $rayTxt . ' uvidíš, které pravidlo požadavek zastavilo.';
        $tail    = ' Pozor: zkouška běží z adresy tvého hostingu, ne z Discordu, a Cloudflare ji může posuzovat jinak. Rozhoduje řádek „Kliknutí z Discordu“ níž: když se po kliknutí na tlačítko v Discordu objeví nový řádek, Discord se k aplikaci dostal.';
        if ($dOk) {
            return $res(true, 'Zkouška s hlavičkami Discordu prošla: discord.php odpověděl a správně odmítl neplatný podpis. Zastavil se jen požadavek s naším User-Agentem, takže skutečný Discord nejspíš projde. Ověř to řádkem „Kliknutí z Discordu“ níž: po kliknutí na tlačítko v Discordu se tam má objevit nový řádek.', $detail);
        }
        if (!$cf) {
            return $res(false, "discord.php vrací 403 přímo z hostingu (ne z Cloudflare): požadavek odmítá server nebo jeho ochrana (ModSecurity, .htaccess, firewall poskytovatele). Zkontroluj .htaccess ve složce úkolníčku a nastavení WAF u poskytovatele. Discord se pak k úkolníčku nedostane a tlačítka hlásí „neodpověděla včas“.", $detail);
        }
        $kind    = dc_block_kind($p);
        $wafCode = '';
        if (preg_match('~(?:error code:?|Error)\s*(10\d\d)~i', $body, $m)) {
            $names   = ['1010' => 'Browser Integrity Check', '1015' => 'limit počtu požadavků', '1020' => 'pravidlo WAF'];
            $wafCode = ' (chyba ' . $m[1] . ': ' . ($names[$m[1]] ?? 'blokace') . ')';
        }
        $why  = [
            'challenge' => 'Cloudflare po zkoušce chce ověření „jsi člověk“ (challenge), což Discord splnit neumí. Bývá to Bot Fight Mode / Super Bot Fight Mode, nebo WAF pravidlo s akcí Managed Challenge. ' . $where2 . ' Bot Fight Mode jde u bezplatného plánu jen vypnout (Security → Bots); WAF pravidlu přidej výjimku (Skip) pro cestu …/discord.php.',
            'waf'       => 'Požadavek zastavila ochrana Cloudflare' . $wafCode . '. ' . $where2 . ' Přidej výjimku (Skip) pro cestu …/discord.php, nebo pravidlo uprav.',
            'plain'     => $reached
                ? 'Zastavuje to WAF nebo pravidlo hostingu (ModSecurity) jen u požadavků POST. ' . $where2
                : "Odpověď je holá, bez známek WAF nebo ověření. Nejčastěji to je Cloudflare Access: akce politiky aplikace pro {$where} musí být Bypass (ne Allow: i Allow s „Everyone“ vyžaduje přihlášení) a hostitel s cestou aplikace musí přesně odpovídat adrese z base_url ({$where}). Když to sedí, zastavuje to hosting. " . $where2,
        ][$kind];
        $head1 = $reached
            ? "Adresa discord.php je z internetu dostupná (GET došel až k aplikaci, výjimka v Cloudflare Access tedy funguje), ale požadavek POST s JSON, jaký posílá Discord, Cloudflare zastaví (HTTP {$code})."
            : "Cloudflare požadavek na discord.php zablokoval (HTTP {$code}), GET k aplikaci taky nedošel.";
        return $res(false, $head1 . ' ' . $why . $tail, $detail);
    }
    if ($code === 404) {
        return $res(false, 'Na téhle adrese discord.php není (404). Zkontroluj base_url v config.php a že soubor leží vedle index.php.');
    }
    if ($code >= 500) {
        return $res(false, "discord.php spadl (HTTP {$code}). Chybu najdeš v error logu PHP na hostingu.");
    }
    return $res(false, "Neočekávaná odpověď na discord.php (HTTP {$code}): " . dc_probe_text($body));
}

function dc_ephemeral(string $text): array
{
    return ['type' => 4, 'data' => ['content' => mb_substr($text, 0, 1900), 'flags' => 64, 'allowed_mentions' => ['parse' => []]]];
}

/** Lidé s daným Discord ID (jeden člověk může být v seznamu víckrát: vedoucí a lokální člověk projektu). */
function dc_people_for(string $uid): array
{
    if ($uid === '') {
        return [];
    }
    $st = db()->prepare('SELECT * FROM people WHERE discord_id = ?');
    $st->execute([$uid]);
    return $st->fetchAll();
}

/** Smí člověk s tímto Discord ID s úkolem hýbat? Kdo je v seznamu mezi všemi (nejen lokálně v projektu), kdo je u úkolu, nebo superadmin. */
function dc_may_act(string $uid, array $task): bool
{
    if ($uid !== '' && $uid === super_discord_id()) {
        return true;
    }
    foreach (dc_people_for($uid) as $p) {
        if ($p['category_id'] === null || (int) $p['id'] === $task['assignee_id'] || in_array((int) $p['id'], $task['helpers'], true)) {
            return true;
        }
    }
    return false;
}

/**
 * Jméno, které se uvede u kliknutí z Discordu. Jedno Discord ID může být u víc lidí (vedoucí a jeho místní podoba v projektu, nebo ID
 * sdílené se superadminem), proto se bere ten, kdo je u úkolu (hlavní pachatel / spolupachatel), pak člověk ze společného seznamu,
 * a teprve potom kdokoli s tímhle ID. Dřív se vzal vždycky ten první v databázi, i když s úkolem neměl nic společného.
 */
function dc_actor_name(string $uid, ?array $task = null): string
{
    $people = dc_people_for($uid);
    if ($task) {
        foreach ($people as $p) {
            if ((int) $p['id'] === $task['assignee_id'] || in_array((int) $p['id'], $task['helpers'], true)) {
                return (string) $p['name'];
            }
        }
    }
    foreach ($people as $p) {
        if ($p['category_id'] === null) {
            return (string) $p['name'];
        }
    }
    foreach ($people as $p) {
        return (string) $p['name'];
    }
    return $uid !== '' && $uid === super_discord_id() ? 'Superadmin' : 'Někdo';
}

/** Zachová jen posledních pár stavových řádků (-# …) a celek vejde do limitu Discordu. */
function dc_status_content(string $content, string $line): string
{
    $lines  = $content === '' ? [] : explode("\n", $content);
    $status = [];
    $rest   = [];
    foreach ($lines as $l) {
        if (strpos($l, '-# ') === 0) {
            $status[] = $l;
        } else {
            $rest[] = $l;
        }
    }
    if ($line !== '') {
        $status[] = '-# ' . $line;
    }
    $status = array_slice($status, -4);
    $tail   = $status ? "\n" . implode("\n", $status) : '';
    $head   = implode("\n", $rest);
    $room   = 1990 - mb_strlen($tail);
    if (mb_strlen($head) > $room) {
        $head = mb_substr($head, 0, max(0, $room - 1)) . '…';
    }
    return $head . $tail;
}

/** Vytáhne ze zprávy výběry (zdl / zrl) a ostatní řádky (např. odkazy); vrací [zdl[], zrl[], jiné řádky]. */
function dc_split_components(array $rows): array
{
    $zdl = [];
    $zrl = [];
    $other = [];
    foreach ($rows as $row) {
        $keep = [];
        foreach ((array) ($row['components'] ?? []) as $c) {
            $cid = (string) ($c['custom_id'] ?? '');
            if ((int) ($c['type'] ?? 0) === 3 && $cid === 'zdl') {
                foreach ((array) ($c['options'] ?? []) as $o) {
                    $zdl[(string) $o['value']] = $o;
                }
            } elseif ((int) ($c['type'] ?? 0) === 3 && $cid === 'zrl') {
                foreach ((array) ($c['options'] ?? []) as $o) {
                    $zrl[(string) $o['value']] = $o;
                }
            } elseif ((int) ($c['type'] ?? 0) === 2 && (int) ($c['style'] ?? 0) === 5 && !empty($c['url'])) {
                $keep[] = dc_btn_link((string) $c['url'], (string) ($c['label'] ?? 'Otevřít'));
            }
        }
        if ($keep) {
            $other[] = dc_row($keep);
        }
    }
    return [$zdl, $zrl, $other];
}

/** Kliknutí na tlačítko nebo výběr ve zprávě → odpověď pro Discord (upraví zprávu, nebo napíše soukromou poznámku). */
function dc_handle_interaction(array $i): array
{
    $type = (int) ($i['type'] ?? 0);
    if ($type === 1) {
        return ['type' => 1];   // PING při nastavování adresy v Discord Developer Portalu
    }
    if ($type !== 3) {
        return dc_ephemeral('Tohle zmrT neumí.');
    }
    $data = (array) ($i['data'] ?? []);
    $cid  = (string) ($data['custom_id'] ?? '');
    $uid  = (string) ($i['member']['user']['id'] ?? $i['user']['id'] ?? '');
    $msg  = (array) ($i['message'] ?? []);

    $action = null;
    $id     = 0;
    $isMenu = false;
    if (preg_match('/^(zd|zr):(\d+)$/', $cid, $m)) {
        $action = $m[1] === 'zd' ? 'done' : 'reopen';
        $id     = (int) $m[2];
    } elseif ($cid === 'zdl' || $cid === 'zrl') {
        $action = $cid === 'zdl' ? 'done' : 'reopen';
        $id     = (int) (((array) ($data['values'] ?? []))[0] ?? 0);
        $isMenu = true;
    }
    if ($cid === 'zt') {
        return dc_ephemeral('✅ Tlačítka fungují: zmrT slyší kliknutí z Discordu. Teď už je najdeš pod připomínkami a zprávami o úkolech.');
    }
    if ($action === null || $id < 1) {
        return dc_ephemeral('Tohle tlačítko už nic nedělá.');
    }
    $task = get_task($id);
    if (!$task) {
        // úkol je pryč (smazaný): zpráva se jen zbaví tlačítek / možnosti
        if ($isMenu) {
            [$zdl, $zrl, $other] = dc_split_components((array) ($msg['components'] ?? []));
            unset($zdl[(string) $id], $zrl[(string) $id]);
            return dc_menu_update($msg, $zdl, $zrl, $other, '⚠️ Úkol už neexistuje (byl smazán).');
        }
        return ['type' => 7, 'data' => ['content' => dc_status_content((string) ($msg['content'] ?? ''), '⚠️ Úkol už neexistuje (byl smazán).'), 'components' => [], 'allowed_mentions' => ['parse' => []]]];
    }
    if (!dc_may_act($uid, $task)) {
        return dc_ephemeral('Tohle smí udělat jen člověk zapsaný v zmrT s Discord ID. Požádej superadmina, ať ti ho v úkolníčku nastaví.');
    }
    $name = dc_actor_name($uid, $task);
    set_actor('discord', $name);
    $GLOBALS['ZMRT_SRC'] = ['kind' => 'discord', 'short' => 'tlačítkem na Discordu', 'note' => ' (tlačítko na Discordu)'];
    $res = task_set_done($id, $action === 'done', $name, $action === 'done' ? $name : null, ' (tlačítko na Discordu)');
    $now = fmt_dt_cz(now_iso());
    $line = '';
    if ($res['changed']) {
        $line = $action === 'done' ? "✅ Hotovo: {$name}, {$now}" : "↩️ Znovu otevřeno: {$name}, {$now}";
    }
    $doneNow = $action === 'done' || ($res['task'] && !$res['changed'] && $res['task']['completed_at'] !== null);
    if ($isMenu) {
        [$zdl, $zrl, $other] = dc_split_components((array) ($msg['components'] ?? []));
        $fresh = get_task($id);
        $opt   = $fresh ? dc_option($fresh, $fresh['completed_at'] !== null) : null;
        if ($fresh && $opt) {
            if ($fresh['completed_at'] !== null) {
                unset($zdl[(string) $id]);
                $zrl[(string) $id] = $opt;
            } else {
                unset($zrl[(string) $id]);
                $zdl[(string) $id] = $opt;
            }
        }
        if ($line !== '') {
            $line = ($action === 'done' ? '✅ Hotovo: ' : '↩️ Znovu otevřeno: ') . mb_substr((string) $task['title'], 0, 80) . " ({$name}, {$now})";
        }
        return dc_menu_update($msg, $zdl, $zrl, $other, $line);
    }
    // zpráva o jednom úkolu: tlačítko se přepne podle toho, jak úkol právě je
    $fresh = get_task($id);
    $open  = $fresh && $fresh['completed_at'] === null;
    $btns  = [$open ? dc_btn_done($id) : dc_btn_reopen($id)];
    foreach ((array) ($msg['components'] ?? []) as $row) {
        foreach ((array) ($row['components'] ?? []) as $c) {
            if ((int) ($c['type'] ?? 0) === 2 && (int) ($c['style'] ?? 0) === 5 && !empty($c['url'])) {
                $btns[] = dc_btn_link((string) $c['url'], (string) ($c['label'] ?? 'Otevřít'));
            }
        }
    }
    return ['type' => 7, 'data' => [
        'content' => dc_status_content((string) ($msg['content'] ?? ''), $line), 'components' => [dc_row($btns)], 'allowed_mentions' => ['parse' => []],
    ]];
}

/** Odpověď, která upraví zprávu s výběry: přepočítané možnosti a stavový řádek. */
function dc_menu_update(array $msg, array $zdl, array $zrl, array $other, string $line): array
{
    $rows = [];
    if ($zdl) {
        $rows[] = dc_select_row('zdl', '✅ Hotovo: vyber úkol…', $zdl);
    }
    if ($zrl) {
        $rows[] = dc_select_row('zrl', '↩️ Znovu otevřít: vyber úkol…', $zrl);
    }
    foreach ($other as $o) {
        $rows[] = $o;
    }
    return ['type' => 7, 'data' => [
        'content' => dc_status_content((string) ($msg['content'] ?? ''), $line), 'components' => array_slice($rows, 0, 5), 'allowed_mentions' => ['parse' => []],
    ]];
}

/** Datum a čas ve tvaru „D. M. RRRR, HH:MM“ pro stavové řádky. */
function fmt_dt_cz(string $iso): string
{
    $d = DateTimeImmutable::createFromFormat('Y-m-d H:i:s', $iso, tz());
    return $d ? $d->format('d. m. Y, H:i') : $iso;
}

/* ------------------------------------------------------------------ */
/*  Čekání skončilo (připomenutí „čeká na někoho“)                      */
/* ------------------------------------------------------------------ */

/**
 * Úkoly, u kterých skončila doba čekání, se připomenou (soukromě pachatelům + souhrn do kanálu) – jednou.
 * Vrací počet připomenutých úkolů.
 */
function run_waiting_reminders(?DateTimeImmutable $now = null): int
{
    $now   = $now ?? new DateTimeImmutable('now', tz());
    $pdo   = db();
    $today = $now->format('Y-m-d');
    $st = $pdo->prepare("SELECT t.id FROM tasks t JOIN categories c ON c.id = t.category_id
        WHERE t.completed_at IS NULL AND t.deleted_at IS NULL AND c.deleted_at IS NULL AND c.solved = 0
          AND t.waiting_for <> '' AND t.waiting_until IS NOT NULL AND t.waiting_until <= ? AND t.waiting_notified = 0
        ORDER BY t.waiting_until, t.id");
    $st->execute([$today]);
    $ids = array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
    $st->closeCursor();
    if (!$ids) {
        return 0;
    }
    $ping       = (bool) cfg('channel_mentions', true);
    $channel    = [];
    $perPerson  = [];
    foreach ($ids as $id) {
        $task = get_task($id);
        if (!$task) {
            continue;
        }
        $pdo->prepare('UPDATE tasks SET waiting_notified = 1 WHERE id = ?')->execute([$id]);
        $tp   = task_people($task);
        $link = task_link($id);
        $line = '⏳ **' . $task['title'] . '** · čeká na: ' . $task['waiting_for'] . ' (do ' . fmt_date($task['waiting_until']) . ')';
        $channel[] = ['t' => $line . ($tp['all'] ? ' · ' . people_line($tp['all'], $ping) : ' · bez pachatele'), 'id' => $id];
        foreach ($tp['all'] as $p) {
            $perPerson[$p['id']]['person'] = $p;
            $perPerson[$p['id']]['lines'][] = ['t' => $line . ($link ? ' ' . $link : ''), 'id' => $id];
            $perPerson[$p['id']]['cats'][] = (int) $task['category_id'];
        }
    }
    foreach ($perPerson as $pp) {
        $access = project_access_block($pp['cats'], $pp['person']);
        foreach (chunk_lines_ids("**⏳ Čekání skončilo**\nUž je čas se ozvat nebo zjistit, jak to vypadá. Čekání můžeš v detailu úkolu prodloužit.", $pp['lines'], mb_strlen($access)) as $ch) {
            dm_to([$pp['person']], $ch['text'] . $access, [], dc_select_done($ch['ids']));
        }
    }
    foreach (chunk_lines_ids('**⏳ Čekání skončilo**', $channel) as $ch) {
        queue_message('channel', '', $ch['text'], null, dc_select_done($ch['ids']));
    }
    return count($ids);
}

/* ------------------------------------------------------------------ */
/*  Týdenní přehled „co hoří“ (kdo si ho zapne, dostane ho soukromě)    */
/* ------------------------------------------------------------------ */

/** Obsah týdenního přehledu pro jednoho člověka: [text, ids úkolů pro výběr „Hotovo“]. */
function weekly_digest_for(array $person, ?DateTimeImmutable $now = null): array
{
    $now    = $now ?? new DateTimeImmutable('now', tz());
    $today  = $now->format('Y-m-d');
    $weekTo = $now->modify('+6 days')->format('Y-m-d');
    $pid    = (int) $person['id'];
    $st = db()->prepare("SELECT t.id, t.title, t.due_date, t.red_flag, t.waiting_for, t.waiting_until, t.waiting_notified, t.assignee_id
        FROM tasks t JOIN categories c ON c.id = t.category_id
        WHERE t.completed_at IS NULL AND t.deleted_at IS NULL AND c.deleted_at IS NULL AND c.solved = 0
          AND (t.assignee_id = ? OR t.id IN (SELECT task_id FROM task_helpers WHERE person_id = ?))
        ORDER BY COALESCE(t.due_date, '9999-12-31'), t.id");
    $st->execute([$pid, $pid]);
    $rows = $st->fetchAll();
    $late = $week = $red = $wait = [];
    $used = [];
    foreach ($rows as $r) {
        $isWait = $r['waiting_for'] !== '' && $r['waiting_until'] !== null && $r['waiting_until'] <= $today;
        if ($r['due_date'] !== null && $r['due_date'] < $today) {
            $late[] = $r; $used[$r['id']] = 1;
        } elseif ($r['due_date'] !== null && $r['due_date'] <= $weekTo) {
            $week[] = $r; $used[$r['id']] = 1;
        }
        if ($isWait && !isset($used[$r['id']])) {
            $wait[] = $r; $used[$r['id']] = 1;
        }
    }
    foreach ($rows as $r) {
        if ((int) $r['red_flag'] === 1 && !isset($used[$r['id']])) {
            $red[] = $r;
        }
    }
    $mon = $now->modify('monday this week')->format('j. n.');
    $sun = $now->modify('sunday this week')->format('j. n.');
    $head = "## 🔥 Co ti tento týden hoří\n-# týden {$mon} – {$sun}";
    if (!$late && !$week && !$red && !$wait) {
        return [$head . "\nTenhle týden ti nic nehoří. Užij si to. 🌲", []];
    }
    $line = function (array $r) use ($today): string {
        $s = '• ' . ((int) $r['red_flag'] === 1 ? '🚩 ' : '') . $r['title'];
        if ($r['due_date'] !== null) {
            $d = (int) (new DateTimeImmutable($r['due_date'], tz()))->diff(new DateTimeImmutable($today, tz()))->format('%r%a');
            $s .= ' – ' . fmt_date($r['due_date']) . ($d > 0 ? ' (' . $d . ' ' . ($d === 1 ? 'den' : ($d <= 4 ? 'dny' : 'dní')) . ' po)' : '');
        }
        if ($r['waiting_for'] !== '') {
            $s .= ' · čeká na: ' . $r['waiting_for'];
        }
        return $s;
    };
    $ids = [];
    $sec = function (string $title, array $items) use (&$ids, $line): string {
        if (!$items) {
            return '';
        }
        $out = "\n\n**{$title} (" . count($items) . ')**';
        foreach (array_slice($items, 0, 8) as $r) {
            $out .= "\n" . $line($r);
            $ids[] = (int) $r['id'];
        }
        if (count($items) > 8) {
            $out .= "\n… a dalších " . (count($items) - 8);
        }
        return $out;
    };
    $text = $head . $sec('🔴 Po smrtolajně', $late) . $sec('⏰ Tento týden', $week) . $sec('🚩 Red flag', $red) . $sec('⏳ Čekání skončilo', $wait);
    if (mb_strlen($text) > 1900) {
        $text = mb_substr($text, 0, 1890) . '…';
    }
    return [$text, array_slice($ids, 0, DC_SELECT_MAX)];
}

/**
 * Pošle týdenní přehledy těm, kdo si je zapnuli (v nastavený den a hodinu, jednou za týden). $personId = jen jeden člověk a hned
 * (ruční odeslání „pošli mi to teď“, bez ohledu na zapnutí, den a hodinu). Vrací počet odeslaných.
 */
function weekly_digest_run(?DateTimeImmutable $now = null, ?int $personId = null): int
{
    $now = $now ?? new DateTimeImmutable('now', tz());
    $key = $now->format('o-\WW');
    if ($personId === null) {
        if (!cfg('weekly_digest', true)) {
            return 0;
        }
        if ((int) $now->format('N') !== (int) cfg('weekly_digest_day', 1) || (int) $now->format('G') < (int) cfg('weekly_digest_hour', cfg('reminder_hour', 8))) {
            return 0;
        }
        $people = db()->query("SELECT * FROM people WHERE weekly = 1 AND discord_id <> '' AND dm_enabled = 1")->fetchAll();
    } else {
        $p      = get_person($personId);
        $people = ($p && $p['discord_id'] !== '') ? [$p] : [];
    }
    $n = 0;
    foreach ($people as $p) {
        $mk = 'weekly_sent_' . $p['id'];
        if ($personId === null && meta_get($mk, '') === $key) {
            continue;
        }
        [$text, $ids] = weekly_digest_for($p, $now);
        $comp = dc_select_done($ids);
        if (rtrim((string) cfg('base_url', ''), '/') !== '') {
            $link = dc_btn_link(rtrim((string) cfg('base_url', ''), '/') . '/', 'Otevřít zmrT');
            $comp = array_merge($comp ?: [], [dc_row([$link])]);
        }
        queue_message('dm', (string) $p['discord_id'], $text, null, $comp ?: null);
        if ($personId === null) {
            meta_set($mk, $key);
        }
        $n++;
    }
    return $n;
}

/** Ruční spuštění z příkazové řádky: hned pošle přehled všem, kdo ho mají zapnutý (bez ohledu na den a hodinu). */
function weekly_digest_all_now(): int
{
    $n = 0;
    foreach (db()->query("SELECT id FROM people WHERE weekly = 1 AND discord_id <> '' AND dm_enabled = 1")->fetchAll(PDO::FETCH_COLUMN) as $pid) {
        $n += weekly_digest_run(null, (int) $pid);
    }
    return $n;
}

/* ------------------------------------------------------------------ */
/*  Měsíční záloha jako soubor do společného kanálu                    */
/* ------------------------------------------------------------------ */

/** Zašifruje soubor heslem tak, aby šel rozbalit i příkazem `openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000`. */
function backup_encrypt_openssl(string $src, string $dst, string $password): bool
{
    $data = @file_get_contents($src);
    if ($data === false) {
        return false;
    }
    $salt = random_bytes(8);
    $dk   = hash_pbkdf2('sha256', $password, $salt, 100000, 48, true);
    $enc  = openssl_encrypt($data, 'aes-256-cbc', substr($dk, 0, 32), OPENSSL_RAW_DATA, substr($dk, 32, 16));
    return $enc !== false && file_put_contents($dst, 'Salted__' . $salt . $enc) !== false;
}

/**
 * Vyrobí zašifrovanou zálohu (ZIP s AES-256, jinak soubor pro openssl) do data/. Vrací [cesta relativní k aplikaci, název souboru, chyba].
 */
function backup_make_encrypted(string $label): array
{
    $pw = (string) cfg('backup_discord_password', '');
    if (mb_strlen($pw) < 8) {
        return [null, null, 'V config.php chybí backup_discord_password (alespoň 8 znaků). Záloha se bez hesla na Discord neposílá, protože obsahuje všechno včetně hashů hesel.'];
    }
    $dir = __DIR__ . '/data';
    $raw = $dir . '/discord-zaloha-' . $label . '.sqlite';
    @unlink($raw);
    try {
        db()->exec("VACUUM INTO '" . str_replace("'", "''", $raw) . "'");
    } catch (Throwable $e) {
        return [null, null, 'Zálohu databáze se nepodařilo vyrobit: ' . $e->getMessage()];
    }
    if (!is_file($raw)) {
        return [null, null, 'Zálohu databáze se nepodařilo vyrobit.'];
    }
    $useZip = class_exists('ZipArchive') && defined('ZipArchive::EM_AES_256') && !cfg('backup_discord_openssl', false);
    try {
        if ($useZip) {
            $name = 'zmrt-zaloha-' . $label . '.zip';
            $dst  = $dir . '/discord-zaloha-' . $label . '.zip';
            @unlink($dst);
            $zip = new ZipArchive();
            if ($zip->open($dst, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) {
                return [null, null, 'ZIP se nepodařilo vytvořit.'];
            }
            $zip->addFile($raw, 'ukolnicek.sqlite');
            $zip->setEncryptionName('ukolnicek.sqlite', ZipArchive::EM_AES_256, $pw);
            if (!$zip->close()) {
                return [null, null, 'ZIP se nepodařilo zapsat.'];
            }
        } else {
            $name = 'zmrt-zaloha-' . $label . '.sqlite.enc';
            $dst  = $dir . '/discord-zaloha-' . $label . '.enc';
            if (!backup_encrypt_openssl($raw, $dst, $pw)) {
                return [null, null, 'Zálohu se nepodařilo zašifrovat (chybí openssl?).'];
            }
        }
    } finally {
        @unlink($raw);
    }
    return ['data/' . basename($dst), $name, null];
}

/**
 * Měsíční záloha do společného kanálu na Discordu (soubor je zašifrovaný heslem z config.php).
 * $force = hned, bez ohledu na měsíc a hodinu. Vrací ['ok' => bool, 'sent' => bool, 'msg' => text].
 */
function backup_discord_run(bool $force = false, ?DateTimeImmutable $now = null): array
{
    $now = $now ?? new DateTimeImmutable('now', tz());
    if (!$force && !cfg('backup_discord', true)) {
        return ['ok' => true, 'sent' => false, 'msg' => 'vypnuto'];
    }
    $key = $now->format('Y-m');
    if (!$force) {
        $last = meta_get('backup_discord_last', '');
        if ($last >= $key) {
            return ['ok' => true, 'sent' => false, 'msg' => 'tento měsíc už je'];
        }
        if ((int) $now->format('G') < (int) cfg('reminder_hour', 8)) {
            return ['ok' => true, 'sent' => false, 'msg' => 'čeká na hodinu'];
        }
        if ($last === '' && (int) $now->format('j') > 3) {
            meta_set('backup_discord_last', $key);   // nainstalováno uprostřed měsíce: první záloha až další měsíc
            return ['ok' => true, 'sent' => false, 'msg' => 'první záloha příští měsíc'];
        }
    }
    if ((string) cfg('discord_channel_webhook', '') === '' && (string) cfg('discord_channel_id', '') === '') {
        return ['ok' => false, 'sent' => false, 'msg' => 'Není nastaven kanál, kam by se záloha poslala.'];
    }
    // staré nepoužité soubory z neodeslaných pokusů
    foreach (glob(__DIR__ . '/data/discord-zaloha-*') ?: [] as $f) {
        if (@filemtime($f) < time() - 35 * 86400) {
            @unlink($f);
        }
    }
    [$rel, $name, $err] = backup_make_encrypted($now->format('Y-m'));
    if ($err !== null) {
        meta_set('backup_discord_error', $err);
        meta_set('backup_discord_error_at', now_iso());
        if (!$force) {
            meta_set('backup_discord_last', $key);   // ať se chyba neopakuje při každé kontrole; hlásí se v okně Discord
        }
        return ['ok' => false, 'sent' => false, 'msg' => $err];
    }
    $size = (int) @filesize(__DIR__ . '/' . $rel);
    $max  = (int) (((float) cfg('backup_discord_max_mb', 9)) * 1048576);
    $label = $now->format('m/Y');
    if ($size > $max) {
        @unlink(__DIR__ . '/' . $rel);
        $msg = sprintf('💾 **Měsíční záloha zmrT (%s)** je moc velká pro Discord (%.1f MB). Zůstala na serveru ve složce data/ (autozaloha-…), stáhni ji přes FTP.', $label, $size / 1048576);
        queue_message('channel', '', $msg);
        meta_set('backup_discord_last', $key);
        meta_set('backup_discord_error', 'Záloha je moc velká pro Discord (' . round($size / 1048576, 1) . ' MB).');
        meta_set('backup_discord_error_at', now_iso());
        return ['ok' => false, 'sent' => true, 'msg' => 'moc velká'];
    }
    $how  = strpos($name, '.zip') !== false
        ? 'Soubor je zašifrovaný (AES-256), heslo je `backup_discord_password` z config.php. Rozbalíš ho 7-Zipem, WinRARem nebo Keka.'
        : 'Soubor je zašifrovaný (AES-256), heslo je `backup_discord_password` z config.php. Rozšifruješ ho: `openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -in soubor.enc -out ukolnicek.sqlite`.';
    $text = "💾 **Měsíční záloha zmrT ({$label})**\n{$how}\nObnova: nahraj rozbalený `ukolnicek.sqlite` do složky `data/` místo stávajícího.";
    queue_message('channel', '', $text, null, null, ['path' => $rel, 'name' => $name]);
    meta_set('backup_discord_last', $key);
    meta_set('backup_discord_ok_at', now_iso());
    meta_set('backup_discord_error', '');
    return ['ok' => true, 'sent' => true, 'msg' => 'zařazeno k odeslání (' . round($size / 1024) . ' kB)'];
}

/* ------------------------------------------------------------------ */
/*  Zprávy o akcích, hromadném zadání a předání agendy                  */
/* ------------------------------------------------------------------ */

/** Nová akce z balíčku: jedna zpráva do kanálu a každému pachateli jedna soukromá zpráva (ne po zprávě za úkol). */
function notify_event_created(array $ev, array $taskIds): void
{
    $pack = $ev['pack_name'] !== '' ? " (balíček {$ev['pack_name']})" : '';
    $when = fmt_date($ev['date_from']) . ($ev['date_to'] !== $ev['date_from'] ? ' – ' . fmt_date($ev['date_to']) : '');
    $lead = $ev['lead_id'] ? get_person($ev['lead_id']) : null;
    $msg  = "🏕️ **Nová akce: {$ev['name']}**{$pack}\n📅 {$when}";
    if ($taskIds) {
        $msg .= "\nZaloženo úkolů: **" . count($taskIds) . '**' . ($lead ? ' · hlavní pachatel: ' . people_line([$lead], (bool) cfg('channel_mentions', true)) : '');
    }
    if (($u = rtrim((string) cfg('base_url', ''), '/')) !== '') {
        $msg .= "\n<{$u}/>";
    }
    queue_message('channel', '', $msg);
    if ($lead && $taskIds) {
        $lines = [];
        foreach (array_slice($taskIds, 0, 30) as $tid) {
            if ($t = get_task($tid)) {
                $lines[] = '• ' . $t['title'] . ($t['due_date'] ? ' – ' . fmt_date($t['due_date']) : '');
            }
        }
        $dm = "🏕️ **Nová akce: {$ev['name']}** ({$when})\nJsi hlavní pachatel těchto úkolů:\n" . implode("\n", $lines)
            . (count($taskIds) > 30 ? "\n… a dalších " . (count($taskIds) - 30) : '');
        dm_to([$lead], mb_substr($dm, 0, 1900), [(int) ($ev['category_id'] ?? 0)]);
    }
}

/** Akce se posunula: jedna zpráva do kanálu. */
function notify_event_moved(array $ev, int $moved): void
{
    $when = fmt_date($ev['date_from']) . ($ev['date_to'] !== $ev['date_from'] ? ' – ' . fmt_date($ev['date_to']) : '');
    queue_message('channel', '', "📅 **Akce {$ev['name']} má nový termín:** {$when}" . ($moved ? "\nPosunuto smrtolajn úkolů: **{$moved}**" : ''));
}

/** Hromadné zadání ze zápisu: jedna zpráva do kanálu a každému pachateli souhrn jeho nových úkolů. */
function notify_bulk_created(array $taskIds): void
{
    if (!$taskIds) {
        return;
    }
    $ping = (bool) cfg('channel_mentions', true);
    $chan = [];
    $per  = [];
    foreach ($taskIds as $tid) {
        $t = get_task($tid);
        if (!$t) {
            continue;
        }
        $tp   = task_people($t);
        $line = '• **' . $t['title'] . '**' . ($t['due_date'] ? ' – ' . fmt_date($t['due_date']) : '') . ($tp['all'] ? ' · ' . people_line($tp['all'], $ping) : '');
        $chan[] = ['t' => $line, 'id' => null];
        foreach ($tp['all'] as $p) {
            $role = ($tp['assignee'] && $tp['assignee']['id'] === $p['id']) ? 'hlavní pachatel' : 'spolupachatel';
            $per[$p['id']]['person'] = $p;
            $per[$p['id']]['lines'][] = ['t' => '• **' . $t['title'] . '**' . ($t['due_date'] ? ' – ' . fmt_date($t['due_date']) : '') . ' · ' . $role, 'id' => null];
            $per[$p['id']]['cats'][] = (int) $t['category_id'];
        }
    }
    foreach (chunk_lines_ids('📝 **Úkoly ze zápisu schůzky** (' . count($taskIds) . ')', $chan) as $ch) {
        queue_message('channel', '', $ch['text']);
    }
    foreach ($per as $pp) {
        $access = project_access_block($pp['cats'], $pp['person']);
        foreach (chunk_lines_ids('📝 **Dostal:a jsi nové úkoly ze zápisu schůzky**', $pp['lines'], mb_strlen($access)) as $ch) {
            dm_to([$pp['person']], $ch['text'] . $access);
        }
    }
}

/**
 * Z šablony se založila kategorie s úkoly (sama, nebo ručně): jedna zpráva do kanálu (jen souhrn) a každému hlavnímu pachateli
 * jedna soukromá zpráva se seznamem jeho úkolů.
 */
function notify_cattpl_created(array $tpl, int $catId, string $name, array $taskIds, bool $auto): void
{
    $ping  = (bool) cfg('channel_mentions', true);
    $dues  = [];
    $per   = [];
    foreach ($taskIds as $tid) {
        $t = get_task($tid);
        if (!$t) {
            continue;
        }
        if ($t['due_date']) {
            $dues[] = $t['due_date'];
        }
        if ($t['assignee_id'] && ($p = get_person((int) $t['assignee_id']))) {
            $per[$p['id']]['person'] = $p;
            $per[$p['id']]['lines'][] = ['t' => '• **' . $t['title'] . '**' . ($t['due_date'] ? ' – ' . fmt_date($t['due_date']) : ''), 'id' => null];
            $per[$p['id']]['cats'][] = $catId;
        }
    }
    sort($dues);
    $people = array_map(fn($x) => $x['person'], array_values($per));
    $msg    = '🗂️ **' . ($auto ? 'Nová kategorie ze šablony' : 'Založena kategorie ze šablony') . ': ' . $name . '**'
        . "\nŠablona: " . $tpl['name'] . ' · úkolů: **' . count($taskIds) . '**'
        . ($dues ? "\nSmrtolajny: " . fmt_date($dues[0]) . ($dues[count($dues) - 1] !== $dues[0] ? ' – ' . fmt_date($dues[count($dues) - 1]) : '') : '')
        . ($people ? "\nHlavní pachatelé: " . people_line($people, $ping) : '');
    if (($u = rtrim((string) cfg('base_url', ''), '/')) !== '') {
        $msg .= "\n<{$u}/>";
    }
    queue_message('channel', '', mb_substr($msg, 0, 1900));
    foreach ($per as $pp) {
        $access = project_access_block($pp['cats'], $pp['person']);
        foreach (chunk_lines_ids('🗂️ **Nová kategorie ' . $name . ': dostal:a jsi tyto úkoly**', $pp['lines'], mb_strlen($access)) as $ch) {
            dm_to([$pp['person']], $ch['text'] . $access);
        }
    }
}

/** Předání agendy: jedna zpráva do kanálu a příjemci jedna soukromá zpráva se seznamem. */
function notify_handover(array $from, array $byTarget): void
{
    $ping  = (bool) cfg('channel_mentions', true);
    $total = 0;
    $parts = [];
    foreach ($byTarget as $to => $items) {
        $p = get_person((int) $to);
        if (!$p) {
            continue;
        }
        $total += count($items);
        $parts[] = '• ' . people_line([$p], $ping) . ': **' . count($items) . '** ' . (count($items) === 1 ? 'úkol' : (count($items) <= 4 ? 'úkoly' : 'úkolů'));
        $lines = [];
        $cats  = [];
        foreach (array_slice($items, 0, 25) as $it) {
            $lines[] = '• ' . $it['title'] . ($it['due'] ? ' – ' . fmt_date($it['due']) : '') . ' · ' . ($it['main'] ? 'hlavní pachatel' : 'spolupachatel');
            $cats[]  = (int) $it['cat'];
        }
        $access = project_access_block($cats, $p);
        $dm = '📦 **Předání agendy:** ' . $from['name'] . ' ti předal:a úkoly (' . count($items) . ")\n" . implode("\n", $lines)
            . (count($items) > 25 ? "\n… a dalších " . (count($items) - 25) : '');
        dm_to([$p], mb_substr($dm, 0, 1900 - mb_strlen($access)) . $access);
    }
    if ($parts) {
        queue_message('channel', '', '📦 **Předání agendy:** ' . $from['name'] . " předal:a úkoly ({$total})\n" . implode("\n", $parts));
    }
}
