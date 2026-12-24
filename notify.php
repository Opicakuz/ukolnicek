<?php
/**
 * Úkolníček – Discord: fronta zpráv, odesílání, texty notifikací a připomínky smrtolajn.
 */
require_once __DIR__ . '/lib.php';
require_once __DIR__ . '/gcal.php';
require_once __DIR__ . '/gme.php';
require_once __DIR__ . '/akce.php';
require_once __DIR__ . '/sablony.php';
require_once __DIR__ . '/dcui.php';

/* ------------------------------------------------------------------ */
/*  Nízká úroveň: HTTP a Discord API                                   */
/* ------------------------------------------------------------------ */

function http_json(string $method, string $url, ?array $body, array $headers = []): array
{
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_CUSTOMREQUEST  => $method,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT        => 8,
        CURLOPT_CONNECTTIMEOUT => 5,
        CURLOPT_HTTPHEADER     => array_merge([
            'Content-Type: application/json',
            'User-Agent: DiscordBot (ukolnicek, 1.0)',
        ], $headers),
    ]);
    if ($body !== null) {
        curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    }
    $resp = curl_exec($ch);
    $err  = curl_error($ch);
    $code = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);

    return [
        'code'  => $code,
        'body'  => ($resp === false || $resp === '') ? null : json_decode((string) $resp, true),
        'error' => $err,
    ];
}

/** Pošle zprávu s přílohou (multipart): JSON zprávy a soubor. */
function http_multipart(string $method, string $url, array $json, string $path, string $name, array $headers = []): array
{
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_CUSTOMREQUEST  => $method,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT        => 40,
        CURLOPT_CONNECTTIMEOUT => 5,
        CURLOPT_HTTPHEADER     => array_merge(['User-Agent: DiscordBot (ukolnicek, 1.0)'], $headers),
        CURLOPT_POSTFIELDS     => [
            'payload_json' => json_encode($json, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
            'files[0]'     => new CURLFile($path, 'application/octet-stream', $name),
        ],
    ]);
    $resp = curl_exec($ch);
    $err  = curl_error($ch);
    $code = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);
    return ['code' => $code, 'body' => ($resp === false || $resp === '') ? null : json_decode((string) $resp, true), 'error' => $err];
}

function discord_base(): string
{
    return rtrim((string) cfg('discord_api_base', 'https://discord.com/api/v10'), '/');
}

function discord_bot_headers(): array
{
    return ['Authorization: Bot ' . cfg('discord_bot_token', '')];
}

/** Vrátí [ok(bool), chyba(string), retry_after(sekundy)] */
function result_from(array $r, array $okCodes = [200, 201, 204]): array
{
    if (in_array($r['code'], $okCodes, true)) {
        return [true, '', 0];
    }
    $msg = $r['error'] ?: ('HTTP ' . $r['code']);
    if (is_array($r['body']) && isset($r['body']['message'])) {
        $msg .= ': ' . $r['body']['message'];
    }
    if (is_array($r['body']) && !empty($r['body']['errors']) && is_array($r['body']['errors'])) {   // 400 Invalid Form Body: Discord píše, které pole se mu nelíbí
        $msg .= ' ' . mb_substr((string) json_encode($r['body']['errors'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 0, 220);
    }
    $retry = ($r['code'] === 429 && is_array($r['body'])) ? (float) ($r['body']['retry_after'] ?? 1) : 0;
    return [false, $msg, $retry];
}

/**
 * Srozumitelně česky, proč Discord zprávu do kanálu nepřijal. Vstupem je text chyby z result_from(), například „HTTP 403: Missing Access“.
 * Vrací větu s radou, co v nastavení opravit (a v závorce původní odpověď Discordu, ať je co vyhledat).
 */
function discord_error_hint(string $err): string
{
    $e = mb_strtolower($err);
    if (strpos($e, 'http 401') === 0 || strpos($e, '401: unauthorized') !== false) {
        $why = 'Discord nepřijal token bota. Zkontroluj discord_bot_token v config.php (Developer Portal → Bot → Reset Token, a vlož ho znovu celý).';
    } elseif (strpos($e, 'missing access') !== false) {
        $why = 'Bot do kanálu nevidí. Pozvi ho na server a v kanálu (Upravit kanál → Oprávnění) mu povol „Zobrazit kanál“ a „Odesílat zprávy“.';
    } elseif (strpos($e, 'missing permissions') !== false || strpos($e, 'cannot send messages') !== false) {
        $why = 'Bot v kanálu nesmí psát. V kanálu (Upravit kanál → Oprávnění) mu povol „Odesílat zprávy“.';
    } elseif (strpos($e, 'unknown channel') !== false || strpos($e, 'http 404') === 0) {
        $why = 'Kanál s tímhle ID neexistuje, nebo ho bot nevidí. Zkontroluj discord_channel_id v config.php (v Discordu zapni vývojářský režim, klikni na kanál pravým tlačítkem a zvol Kopírovat ID kanálu).';
    } elseif (strpos($e, 'http 429') === 0) {
        $why = 'Discord teď zpomaluje posílání zpráv. Zkus to za pár sekund.';
    } elseif (strpos($e, 'http 400') === 0) {
        $why = 'Discord odmítl samotnou zprávu (tvar nebo obsah).';
    } elseif (strpos($e, 'http 5') === 0) {
        $why = 'Discord má zrovna potíže na své straně. Zkus to za chvíli.';
    } elseif (strpos($e, 'http ') !== 0) {
        $why = 'Server s úkolníkem se na Discord nedovolal (síť, nebo hosting blokuje odchozí spojení).';
    } else {
        $why = '';
    }
    return trim($why . ' (Odpověď Discordu: ' . $err . ')');
}

function discord_dm_channel(string $discordId, bool $refresh = false): array
{
    $pdo = db();
    if (!$refresh) {
        $st = $pdo->prepare('SELECT channel_id FROM dm_channels WHERE discord_id = ?');
        $st->execute([$discordId]);
        $cached = $st->fetchColumn();
        if ($cached) {
            return [(string) $cached, ''];
        }
    }
    $r = http_json('POST', discord_base() . '/users/@me/channels', ['recipient_id' => $discordId], discord_bot_headers());
    if ($r['code'] === 200 && is_array($r['body']) && !empty($r['body']['id'])) {
        $pdo->prepare('INSERT OR REPLACE INTO dm_channels (discord_id, channel_id) VALUES (?, ?)')
            ->execute([$discordId, (string) $r['body']['id']]);
        return [(string) $r['body']['id'], ''];
    }
    [, $err] = result_from($r);
    return ['', 'Nelze otevřít DM: ' . $err];
}

/** Tělo zprávy pro Discord: text a případně „embed“ (hezky zformátovaná karta). */
function message_body(string $content, ?array $embed, array $mentions, ?array $components = null): array
{
    $body = ['allowed_mentions' => $mentions];
    if ($content !== '') {
        $body['content'] = $content;
    }
    if ($embed !== null) {
        $body['embeds'] = [$embed];
    }
    if ($components) {
        $body['components'] = $components;
    }
    return $body;
}

/** Pošle zprávu: s přílohou (soubor) multipartem, jinak obyčejným JSON. */
function discord_send(string $url, array $body, ?array $attach, array $headers): array
{
    if ($attach && !empty($attach['path'])) {
        $abs = __DIR__ . '/' . ltrim((string) $attach['path'], '/');
        if (!is_file($abs)) {
            return ['code' => 0, 'body' => null, 'error' => 'Příloha už na serveru není (' . $attach['path'] . ')'];
        }
        return http_multipart('POST', $url, $body, $abs, (string) ($attach['name'] ?? basename($abs)), $headers);
    }
    return http_json('POST', $url, $body, $headers);
}

function discord_post_dm(string $discordId, string $content, ?array $embed = null, ?array $components = null, ?array $attach = null): array
{
    if ((string) cfg('discord_bot_token', '') === '') {
        return [false, 'Chybí discord_bot_token v config.php', 0];
    }
    for ($try = 0; $try < 2; $try++) {
        [$channel, $err] = discord_dm_channel($discordId, $try > 0);
        if ($channel === '') {
            return [false, $err, 0];
        }
        $r = discord_send(discord_base() . '/channels/' . $channel . '/messages',
            message_body($content, $embed, ['parse' => []], $components), $attach, discord_bot_headers());
        if ($r['code'] === 404 && $try === 0) {
            continue; // zastaralý cache DM kanálu
        }
        return result_from($r);
    }
    return [false, 'DM se nepodařilo odeslat', 0];
}

/**
 * Zpráva do společného kanálu. Tlačítka a výběry (components) umí jen bot: obyčejný webhook je ignoruje, proto se zpráva s nimi
 * pošle přes bota (discord_channel_id), když je nastavený; jinak se odešle bez tlačítek.
 */
function discord_post_channel(string $content, ?array $embed = null, ?array $components = null, ?array $attach = null): array
{
    $mentions  = cfg('channel_mentions', true) ? ['parse' => ['users']] : ['parse' => []];
    $webhook   = trim((string) cfg('discord_channel_webhook', ''));
    $channelId = trim((string) cfg('discord_channel_id', ''));
    $botOk     = $channelId !== '' && (string) cfg('discord_bot_token', '') !== '';
    if ($components && $botOk) {
        $webhook = '';   // tlačítka jen přes bota
    }
    if ($webhook !== '') {
        $r = discord_send($webhook, message_body($content, $embed, $mentions), $attach, []);
        return result_from($r);
    }
    if ($botOk) {
        $r = discord_send(discord_base() . '/channels/' . $channelId . '/messages',
            message_body($content, $embed, $mentions, $components), $attach, discord_bot_headers());
        return result_from($r);
    }
    return [false, 'Není nastaven kanál (discord_channel_webhook nebo discord_channel_id)', 0];
}

/* ------------------------------------------------------------------ */
/*  Fronta odchozích zpráv                                             */
/* ------------------------------------------------------------------ */

/** Smí se člověku s tímto Discord ID posílat soukromé zprávy? (existuje a nemá je vypnuté) */
function dm_allowed(string $discordId): bool
{
    $st = db()->prepare('SELECT 1 FROM people WHERE discord_id = ? AND dm_enabled = 1 LIMIT 1');
    $st->execute([$discordId]);
    return (bool) $st->fetchColumn();
}

function queue_message(string $kind, string $target, string $content, ?array $embed = null, ?array $components = null, ?array $attach = null): void
{
    // Neukládáme zprávy pro cíle, které nejsou nastavené – ať se nehromadí chyby.
    if (in_array($kind, ['dm', 'dmsys'], true) && ((string) cfg('discord_bot_token', '') === '' || $target === '')) {
        return;
    }
    if ($kind === 'channel'
        && (string) cfg('discord_channel_webhook', '') === ''
        && (string) cfg('discord_channel_id', '') === '') {
        return;
    }
    if (mb_strlen($content) > 1990) {
        $content = mb_substr($content, 0, 1985) . '…';
    }
    // Tlačítka se do zprávy dávají jen tehdy, když je nastavený veřejný klíč aplikace (jinak by po kliknutí hlásila chybu).
    $components = ($components && dc_buttons_on()) ? $components : null;
    db()->prepare('INSERT INTO outbox (kind, target, content, payload, components, attach, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        ->execute([$kind, $target, $content, $embed === null ? null : json_encode($embed, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
            $components ? json_encode($components, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : null,
            $attach ? json_encode($attach, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : null, now_iso()]);
}

/**
 * Spustí odesílání zpráv „vedle“: pošle do cron.php krátký požadavek a hned se odpojí (cron.php běží dál sám).
 * Používá se tam, kde nesmí nic zdržet odpověď (kliknutí z Discordu: odpověď se čeká 3 sekundy) a server odpověď
 * nepustí ven dřív, než skript skončí. Vyžaduje `cron_key` a `base_url` (nebo `cron_kick_url`) v config.php (cron.php musí být dosažitelný
 * i za Cloudflare Access, viz README). Vrací, jestli se požadavek podařilo odeslat.
 */
function kick_background_cron(): bool
{
    $base = rtrim((string) (cfg('cron_kick_url', '') ?: cfg('base_url', '')), '/');
    $key  = (string) cfg('cron_key', '');
    if ($base === '' || $key === '' || !function_exists('stream_socket_client')) {
        return false;
    }
    $u = parse_url($base);
    if (!is_array($u) || empty($u['host'])) {
        return false;
    }
    $https = strtolower((string) ($u['scheme'] ?? 'https')) === 'https';
    $port  = (int) ($u['port'] ?? ($https ? 443 : 80));
    $fp    = @stream_socket_client(($https ? 'ssl://' : 'tcp://') . $u['host'] . ':' . $port, $errno, $errstr, 1.5);
    if (!$fp) {
        return false;
    }
    stream_set_timeout($fp, 1);
    $path = rtrim((string) ($u['path'] ?? ''), '/') . '/cron.php?bg=1&key=' . rawurlencode($key);
    $host = $u['host'] . (isset($u['port']) ? ':' . $u['port'] : '');
    $ok   = @fwrite($fp, "GET {$path} HTTP/1.1\r\nHost: {$host}\r\nUser-Agent: zmrt-bg\r\nAccept: */*\r\nConnection: close\r\n\r\n") !== false;
    @fclose($fp);
    return $ok;
}

/**
 * Pošle čekající zprávy (nejvýš $limit). Vrací počet odeslaných.
 * Odesílá vždy jen jeden proces; kdo drží zámek, po dokončení fronty ještě jednou zkontroluje,
 * jestli mezitím nepřibyly zprávy od souběžných požadavků – a pošle i ty.
 */
function flush_outbox(int $limit = 25): int
{
    db();   // vytvoří složku data/
    $sent = 0;
    $seen = [];   // co se už v tomhle volání zkoušelo (neúspěšné se nezkouší znovu hned)
    for ($pass = 0; $pass < 4 && $limit > 0; $pass++) {
        $lock = @fopen(__DIR__ . '/data/outbox.lock', 'c');
        if ($lock) {
            $got = false;
            for ($i = 0; $i < 4 && !$got; $i++) {
                $got = flock($lock, LOCK_EX | LOCK_NB);
                if (!$got) {
                    usleep(300000);
                }
            }
            if (!$got) {
                fclose($lock);
                return $sent;   // odesílá jiný proces, ten po sobě frontu zkontroluje
            }
        }
        $pdo  = db();
        $skip = $seen ? ' AND id NOT IN (' . implode(',', array_map('intval', $seen)) . ')' : '';
        $rows = $pdo->query('SELECT * FROM outbox WHERE sent_at IS NULL AND attempts < 6' . $skip . ' ORDER BY id LIMIT ' . (int) $limit)->fetchAll();
        foreach ($rows as $row) {
            $seen[] = (int) $row['id'];
            $limit--;
            // Člověk si mezitím mohl soukromé zprávy vypnout (nebo byl odebrán) – takové zprávy se neposílají.
            $isDm = in_array($row['kind'], ['dm', 'dmsys'], true);   // 'dmsys' = systémová zpráva (obnova hesla): posílá se i bez zapnutých DM
            if ($row['kind'] === 'dm' && !dm_allowed((string) $row['target'])) {
                $pdo->prepare('UPDATE outbox SET attempts = 99, last_error = ? WHERE id = ?')
                    ->execute(['Přeskočeno: člověk má soukromé zprávy vypnuté nebo už není v seznamu.', $row['id']]);
                continue;
            }
            $pdo->prepare('UPDATE outbox SET attempts = attempts + 1 WHERE id = ?')->execute([$row['id']]);
            $embed = !empty($row['payload']) ? json_decode((string) $row['payload'], true) : null;
            $embed = is_array($embed) ? $embed : null;
            $comps = !empty($row['components']) ? json_decode((string) $row['components'], true) : null;
            $comps = is_array($comps) ? $comps : null;
            $attach = !empty($row['attach']) ? json_decode((string) $row['attach'], true) : null;
            $attach = is_array($attach) ? $attach : null;
            [$ok, $err, $retry] = $isDm
                ? discord_post_dm((string) $row['target'], (string) $row['content'], $embed, $comps, $attach)
                : discord_post_channel((string) $row['content'], $embed, $comps, $attach);

            if ($ok) {
                $pdo->prepare('UPDATE outbox SET sent_at = ?, last_error = NULL WHERE id = ?')->execute([now_iso(), $row['id']]);
                if ($attach && !empty($attach['path']) && strpos((string) $attach['path'], 'data/discord-zaloha-') === 0) {
                    @unlink(__DIR__ . '/' . $attach['path']);   // záloha už je na Discordu, soubor na serveru netřeba
                }
                if ($row['kind'] === 'dmsys') {   // heslo v databázi po odeslání nezůstává
                    $pdo->prepare('UPDATE outbox SET content = ? WHERE id = ?')->execute(['[zpráva s heslem, po odeslání smazána]', $row['id']]);
                }
                $sent++;
            } else {
                $pdo->prepare('UPDATE outbox SET last_error = ? WHERE id = ?')->execute([mb_substr($err, 0, 300), $row['id']]);
                if ($retry > 0) {
                    usleep((int) min($retry, 3) * 1000000);
                }
            }
            usleep(250000); // šetrnost k limitům Discordu
        }
        if (!$rows) {
            // úklid starých odeslaných zpráv a dávno vzdaných pokusů
            $pdo->prepare("UPDATE outbox SET content = '[zpráva s heslem, smazána]' WHERE kind = 'dmsys' AND created_at < datetime('now', '-1 day') AND content <> '[zpráva s heslem, po odeslání smazána]'")->execute();
            $pdo->prepare("DELETE FROM outbox WHERE sent_at IS NOT NULL AND sent_at < datetime('now', '-14 days')")->execute();
            $pdo->prepare("DELETE FROM ops WHERE created_at < datetime('now', '-30 days')")->execute();   // zapsané offline změny starší než 30 dní
            $pdo->prepare("DELETE FROM outbox WHERE sent_at IS NULL AND attempts >= 6 AND created_at < datetime('now', '-30 days')")->execute();
        }
        if ($lock) {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
        if (!$rows) {
            break;   // fronta je prázdná
        }
    }
    return $sent;
}

/* ------------------------------------------------------------------ */
/*  Texty notifikací                                                   */
/* ------------------------------------------------------------------ */

function mention(?array $p, bool $ping = true): string
{
    if (!$p) {
        return '—';
    }
    return ($ping && $p['discord_id'] !== '') ? '<@' . $p['discord_id'] . '>' : $p['name'];
}

function task_link(int $taskId): string
{
    $base = rtrim((string) cfg('base_url', ''), '/');
    return $base === '' ? '' : '<' . $base . '/#task-' . $taskId . '>';
}

/** Adresa úkolníčku, na které se lidé přihlašují (do zpráv s přístupem k projektu). Bez nastavené `base_url` se použije adresa zmrt. */
function app_login_url(): string
{
    $base = rtrim((string) cfg('base_url', ''), '/');
    return $base !== '' ? $base : 'https://oddiltitio.cz/zmrt';
}

/** Má člověk vlastní účet (osobní heslo vedoucího, nebo je to superadmin)? Ti se heslem k projektu nepřihlašují a heslo se jim do zpráv nedává. */
function person_has_own_account(int $personId): bool
{
    if ($personId <= 0) {
        return false;
    }
    $st = db()->prepare('SELECT 1 FROM leaders WHERE person_id = ? LIMIT 1');
    $st->execute([$personId]);
    return (bool) $st->fetchColumn() || super_person_id() === $personId;
}

/**
 * Přístup k projektu pro soukromou zprávu: heslo k projektu (kategorie, které se zpráva týká) a odkaz k přihlášení.
 * Vrací '' – kategorie heslo nemá, nebo adresát má vlastní účet (vedoucí a superadmin heslo k projektu neznají a nepotřebují).
 * Do kanálu se tohle nikdy nedává, jen do soukromých zpráv.
 */
function project_access_block(array $catIds, ?array $person): string
{
    if (!$person || person_has_own_account((int) ($person['id'] ?? 0))) {
        return '';
    }
    $lines = [];
    foreach (array_slice(array_values(array_unique(array_map('intval', $catIds))), 0, 6) as $cid) {
        $c = get_category($cid);
        if (!$c || (string) $c['project_password'] === '') {
            continue;
        }
        $pw      = (string) $c['project_password'];
        $lines[] = '🔑 Heslo k projektu **' . $c['name'] . '**: ' . (strpos($pw, '`') === false ? '`' . $pw . '`' : $pw);
    }
    if (!$lines) {
        return '';
    }
    return "\n" . implode("\n", $lines) . "\n🔗 Přihlášení: <" . app_login_url() . '>';
}

/** Odkaz na detail úkolu, který rovnou ukáže komentáře (#task-ID-komentare). */
function task_comments_link(int $taskId): string
{
    $base = rtrim((string) cfg('base_url', ''), '/');
    return $base === '' ? '' : '<' . $base . '/#task-' . $taskId . '-komentare>';
}

/**
 * Zmínka (@) v komentáři: zmíněný dostane soukromou zprávu s kopií komentáře a odkazem na detail úkolu s komentáři.
 * Vrací jména těch, komu se DM poslat nedá (bez Discord ID, vypnuté DM, bot nenastaven) – autor se to dozví.
 */
function notify_mention(array $task, string $author, string $body, array $people): array
{
    $link = task_comments_link((int) $task['id']);
    $head = '💬 **' . $author . '** tě zmiňuje v komentáři k úkolu **' . $task['title'] . "**\n";
    $tail = $link === '' ? '' : "\n" . $link;
    $cid  = (int) $task['category_id'];
    $maxAccess = 0;   // nejdelší blok s heslem k projektu mezi adresáty: místo na něj se ukrojí z citace komentáře
    foreach ($people as $p) {
        $maxAccess = max($maxAccess, mb_strlen(project_access_block([$cid], $p)));
    }
    $room = max(100, 1850 - $maxAccess - mb_strlen($head) - mb_strlen($tail));
    $text = comment_plain_text($body);
    if (mb_strlen($text) > $room) {
        $text = rtrim(mb_substr($text, 0, $room - 1)) . '…';
    }
    $quote = implode("\n", array_map(fn($l) => '> ' . $l, preg_split('/\R/u', $text)));
    $msg   = $head . $quote . $tail;
    $skipped = [];
    $botOn   = (string) cfg('discord_bot_token', '') !== '';
    foreach ($people as $p) {
        if ($botOn && $p['discord_id'] !== '' && (int) ($p['dm_enabled'] ?? 1) === 1) {
            dm_to([$p], $msg, [$cid]);
        } else {
            $skipped[] = $p['name'];
        }
    }
    return $skipped;
}

/** Vrátí ['assignee' => row|null, 'helpers' => row[], 'all' => row[]] */
function task_people(array $task): array
{
    $assignee = get_person($task['assignee_id'] ?? null);
    $helpers  = [];
    foreach ($task['helpers'] ?? [] as $hid) {
        if ($p = get_person((int) $hid)) {
            $helpers[] = $p;
        }
    }
    $all = $assignee ? array_merge([$assignee], $helpers) : $helpers;
    return ['assignee' => $assignee, 'helpers' => $helpers, 'all' => $all];
}

function people_line(array $people, bool $ping): string
{
    return implode(', ', array_map(fn($p) => mention($p, $ping), $people));
}

function task_summary_parts(array $task): array
{
    $cat   = get_category((int) $task['category_id']);
    $parts = [];
    if ($cat) {
        $parts[] = 'kategorie ' . $cat['name'];
    }
    if (!empty($task['due_date'])) {
        $parts[] = 'smrtolajna ' . fmt_due($task);
    }
    return $parts;
}

/** Odkazy úkolu do Discord zprávy (v <> se z nich nedělají velké náhledy). */
function links_block(array $task): string
{
    $out = '';
    $n   = 0;
    foreach ($task['links'] ?? [] as $l) {
        if (mb_strlen($l['url']) > 300 || $n >= 6) {
            continue;   // moc dlouhé adresy a přebytek by zpráva neunesla
        }
        $out .= "\n• " . ($l['title'] !== '' ? $l['title'] . ' – ' : '') . '<' . $l['url'] . '>';
        $n++;
    }
    return $out === '' ? '' : "\n🔗 **Odkazy:**" . $out;
}

/**
 * Soukromá zpráva všem z $people, kdo mají Discord ID a soukromé zprávy zapnuté.
 * $catIds = kategorie, kterých se zpráva týká: u těch s heslem k projektu se ke zprávě připojí heslo a odkaz k přihlášení
 * (jen lidem bez vlastního účtu, viz project_access_block).
 */
function dm_to(array $people, string $text, array $catIds = [], ?array $components = null): void
{
    foreach ($people as $p) {
        if ($p['discord_id'] !== '' && (int) ($p['dm_enabled'] ?? 1) === 1) {
            queue_message('dm', $p['discord_id'], $text . ($catIds ? project_access_block($catIds, $p) : ''), null, $components);
        }
    }
}

/* ------------------------------------------------------------------ */
/*  Čerstvý úkol: oznámení se drží, než se údaje ustálí                */
/* ------------------------------------------------------------------ */

/** Kolik minut po založení nového úkolu se mlčí o zadání i o změnách (config `new_task_hold_min`, výchozí 30; 0 = jako dřív, hned). */
function new_task_hold_min(): int
{
    return max(0, min(1440, (int) cfg('new_task_hold_min', 30)));
}

/**
 * Úkol právě založený v úkolníčku: oznámení o zadání odejde až po `new_task_hold_min` minutách (cron_cycle → run_held_notices),
 * a to jedno, s konečnými údaji. Úpravy v téhle době (doplňování smrtolajny, lidí…) nic neposílají.
 * $noDm = lidé, kterým se soukromá zpráva neposílá (tvůrce úkolu, který se k němu sám přidělil).
 */
function hold_new_task(int $taskId, array $noDm = []): void
{
    $due = (new DateTimeImmutable('now', tz()))->modify('+' . new_task_hold_min() . ' minutes')->format('Y-m-d H:i:s');
    db()->prepare('INSERT OR REPLACE INTO held_notices (task_id, due_at, no_dm) VALUES (?, ?, ?)')
        ->execute([$taskId, $due, implode(',', array_map('intval', $noDm))]);
}

/** Drží se oznámení tohoto úkolu? Vrací řádek (due_at = kdy odejde), nebo null. */
function held_row(int $taskId): ?array
{
    $st = db()->prepare('SELECT * FROM held_notices WHERE task_id = ?');
    $st->execute([$taskId]);
    return $st->fetch() ?: null;
}

/**
 * Pošle zadržené oznámení: kdo je u úkolu teď, dostane jedno „Byl ti přidělen úkol“ s konečnými údaji, do kanálu jde jedno „Zadáno“.
 * $task = stav úkolu, o kterém se oznamuje (výchozí aktuální). Řádek se maže první, takže se nic nepošle dvakrát.
 * Úkol, který je mezitím hotový nebo smazaný, nebo nemá nikoho, se neoznamuje.
 */
function release_held(int $taskId, ?array $task = null): bool
{
    $pdo = db();
    $st  = $pdo->prepare('SELECT * FROM held_notices WHERE task_id = ?');
    $st->execute([$taskId]);
    $row = $st->fetch();
    if (!$row) {
        return false;
    }
    $del = $pdo->prepare('DELETE FROM held_notices WHERE task_id = ?');
    $del->execute([$taskId]);
    if ($del->rowCount() < 1) {
        return false;   // mezitím ho odeslal jiný proces
    }
    $task = $task ?? get_task($taskId);
    if (!$task || $task['completed_at'] !== null) {
        return false;
    }
    $ids = array_values(array_filter(array_merge([$task['assignee_id']], $task['helpers'])));
    if (!$ids) {
        return false;
    }
    $noDm = array_values(array_filter(array_map('intval', explode(',', (string) $row['no_dm']))));
    notify_assigned($task, $ids, $noDm);
    cover_reminders($task);   // smrtolajnu už lidé znají z oznámení, připomínky „co už mělo přijít“ se jen označí
    return true;
}

/** Odešle oznámení všech úkolů, kterým uplynula doba držení. Vrací počet úkolů, o kterých se dalo vědět. */
function run_held_notices(): int
{
    $st = db()->prepare('SELECT task_id FROM held_notices WHERE due_at <= ? ORDER BY due_at, task_id LIMIT 100');
    $st->execute([now_iso()]);
    $n = 0;
    foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $id) {
        if (release_held((int) $id)) {
            $n++;
        }
    }
    return $n;
}

/** Nový úkol / změna pachatelů – $newIds jsou lidé, kterým byl úkol právě přidělen. */
function notify_assigned(array $task, array $newIds, array $noDm = []): void
{
    $tp    = task_people($task);
    $parts = task_summary_parts($task);
    $link  = task_link($task['id']);
    $mentionsOn = (bool) cfg('channel_mentions', true);

    // DM jen nově přiděleným. $noDm = lidé, kterým se soukromá zpráva neposílá (kdo úkol právě sám založil a sám se k němu přidělil, to ví);
    // zpráva do kanálu o zadání se posílá vždy.
    foreach ($tp['all'] as $p) {
        if (!in_array($p['id'], $newIds, true) || in_array((int) $p['id'], array_map('intval', $noDm), true)) {
            continue;
        }
        $role = ($tp['assignee'] && $tp['assignee']['id'] === $p['id']) ? 'hlavní pachatel' : 'spolupachatel';
        $msg  = "📌 **Byl ti přidělen úkol:** {$task['title']}\nJsi {$role}."
            . ($parts ? "\n" . implode(' · ', $parts) : '');
        if ($tp['assignee'] && $role === 'spolupachatel') {
            $msg .= "\nHlavní pachatel: " . $tp['assignee']['name'];
        }
        if ($link) {
            $msg .= "\n" . $link;
        }
        $msg .= project_access_block([(int) $task['category_id']], $p);   // před odkazy: kdyby byla zpráva moc dlouhá, ořízne se konec
        $msg .= links_block($task);
        dm_to([$p], $msg, [], dc_task_components($task));
    }

    // Kanál – jedna zpráva
    $line = "📌 **Zadáno:** {$task['title']}";
    if ($tp['assignee']) {
        $line .= "\nHlavní pachatel: " . mention($tp['assignee'], $mentionsOn);
    }
    if ($tp['helpers']) {
        $line .= "\nSpolupachatelé: " . people_line($tp['helpers'], $mentionsOn);
    }
    if ($parts) {
        $line .= "\n" . implode(' · ', $parts);
    }
    if ($link) {
        $line .= "\n" . $link;
    }
    queue_message('channel', '', $line);
}

/** Úkol je splněný. $by = kdo ho odškrtl na Discordu (tlačítkem); zpráva do kanálu to pak řekne a nabídne „Znovu otevřít“. */
function notify_done(array $task, ?string $by = null): void
{
    $tp   = task_people($task);
    $msg  = "✅ **Vyřešeno:** {$task['title']}";
    if ($tp['all']) {
        $msg .= "\nNapáchali: " . people_line($tp['all'], (bool) cfg('channel_mentions', true));
    }
    if ($by !== null && $by !== '') {
        $msg .= "\nOdškrtl:a na Discordu: **{$by}**";
    }
    queue_message('channel', '', $msg, null, dc_task_components($task, true));
}

/** Splněný úkol někdo vrátil na nevyřešený: zpráva do kanálu a do soukromých zpráv všech řešitelů. */
function notify_reopened(array $task, string $actor, string $how = ''): void
{
    // $how = kdy, kdy byl úkol splněn a odkud vrácení přišlo (drobným písmem pod zprávou): kdyby se někdo divil, je z čeho vyjít.
    $sub  = $how !== '' ? "\n-# {$how}" : '';
    $tp   = task_people($task);
    $link = task_link((int) $task['id']);
    $line = "↩️ **Znovu otevřeno:** {$task['title']}\nÚkol je zase nevyřešený (vrátil:a ho {$actor})." . $sub;
    if ($tp['all']) {
        $line .= "\nŘeší: " . people_line($tp['all'], (bool) cfg('channel_mentions', true));
    }
    if ($link) {
        $line .= "\n" . $link;
    }
    queue_message('channel', '', $line, null, dc_task_components($task, false));
    $dm = "↩️ **Tvůj úkol je zase nevyřešený:** {$task['title']}\nVrátil:a ho {$actor}." . $sub
        . ($link ? "\n" . $link : '');
    dm_to($tp['all'], $dm, [(int) $task['category_id']], dc_task_components($task, false));
}

/** Jednorázové heslo z obnovy: soukromá zpráva přímo na Discord ID (nezávisle na přepínači DM u člověka). */
function notify_password_reset(string $discordId, string $who, string $code): void
{
    $base = rtrim((string) cfg('base_url', ''), '/');
    $msg  = "🔑 **Nové heslo do úkolníčku**\nNěkdo (snad ty) požádal o obnovu hesla k účtu **{$who}**.\n"
        . "Jednorázové heslo: `{$code}`\n"
        . "Platí hodinu. Po přihlášení si zvolíš nové heslo. Dosavadní heslo zatím funguje dál.\n"
        . "Když jsi o nic nežádal:a, nic nedělej a zprávu ignoruj."
        . ($base !== '' ? "\n<{$base}/>" : '');
    queue_message('dmsys', $discordId, $msg);
}

function notify_due_changed(array $task, ?string $old, ?string $new, ?string $oldTime = null, ?string $newTime = null): void
{
    $tp   = task_people($task);
    $fd   = fn(?string $d, ?string $tm): string => fmt_date($d) . ($tm !== null && $tm !== '' ? ', ' . $tm : '');
    $what = $new ? 'nově ' . $fd($new, $newTime) . ($old ? ' (dříve ' . $fd($old, $oldTime) . ')' : '') : 'smrtolajna byla odstraněna';
    $link = task_link($task['id']);

    $msg = "📅 **Změna smrtolajny:** {$task['title']}\n" . $what;
    if ($link) {
        $msg .= "\n" . $link;
    }
    dm_to($tp['all'], $msg, [(int) $task['category_id']]);

    $chan = "📅 **Změna smrtolajny:** {$task['title']} – {$what}";
    if ($tp['all']) {
        $chan .= "\n" . people_line($tp['all'], (bool) cfg('channel_mentions', true));
    }
    queue_message('channel', '', $chan);
}

/* ------------------------------------------------------------------ */
/*  Oslava každého 100. splněného úkolu                                */
/* ------------------------------------------------------------------ */

/** České skloňování: 1 úkol, 2–4 úkoly, 5+ úkolů. */
function cz_count(int $n, string $one, string $few, string $many): string
{
    $num = number_format($n, 0, ',', "\u{00A0}");
    return $num . "\u{00A0}" . ($n === 1 ? $one : ($n >= 2 && $n <= 4 ? $few : $many));
}

/** Kolik různých lidí se podílelo na splněných úkolech (hlavní pachatel nebo spolupachatel). */
function people_who_helped(): int
{
    return (int) db()->query(
        'SELECT COUNT(*) FROM (
            SELECT assignee_id AS pid FROM tasks WHERE completed_at IS NOT NULL AND assignee_id IS NOT NULL
            UNION
            SELECT h.person_id FROM task_helpers h JOIN tasks t ON t.id = h.task_id WHERE t.completed_at IS NOT NULL
         )'
    )->fetchColumn();
}

/** Na kolika splněných úkolech se podílel jeden člověk. */
function person_share(int $personId): int
{
    $st = db()->prepare(
        'SELECT COUNT(*) FROM (
            SELECT id FROM tasks WHERE completed_at IS NOT NULL AND assignee_id = ?
            UNION
            SELECT t.id FROM task_helpers h JOIN tasks t ON t.id = h.task_id WHERE t.completed_at IS NOT NULL AND h.person_id = ?
         )'
    );
    $st->execute([$personId, $personId]);
    return (int) $st->fetchColumn();
}

/**
 * Oslavná zpráva (Discord embed). $person = příjemce soukromé zprávy – přidá se mu
 * jeho osobní podíl; pro společný kanál je null.
 */
function milestone_embed(int $n, ?array $person = null): array
{
    $num = number_format($n, 0, ',', "\u{00A0}");
    $idx = max(0, intdiv($n, 100) - 1);

    if ($n === 100) {
        $title = "🎉 První stovka! {$num} splněných úkolů";
    } elseif ($n === 1000) {
        $title = "🏆 Tisícovka! {$num} splněných úkolů";
    } elseif ($n % 1000 === 0) {
        $title = "🏆 {$num} splněných úkolů – další tisícovka!";
    } else {
        $title = "🎉 {$num} splněných úkolů!";
    }

    // Střední odstavec se střídá, ať se u dalších stovek zpráva neopakuje doslova.
    $reflections = [
        'Za tím číslem je spousta lidských chvil: večery u počítače, zdlouhavé vyřizování, telefonáty, hlídání smrtolajen '
            . 'a stovky drobností, o kterých se neví, dokud se na ně nezapomene. Právě tahle práce je ale základ, na kterém stojí všechno ostatní.',
        'Hodně z toho nebylo vidět. Nikdo netleská, když je všechno včas domluvené, objednané a nachystané, a přitom právě takové věci '
            . 'rozhodují o tom, jestli se akce povede. Tichá, trpělivá práce na pozadí má větší dopad, než se zdá.',
        'Každý z těch úkolů někoho stál čas, energii a trpělivost, často po práci, mezi povinnostmi nebo ve chvíli, kdy se vůbec nechtělo. '
            . 'A přesto se dotáhl. Umění věci dotahovat je vzácné a dá se na něm postavit cokoli.',
        'Velká část z toho byla práce nenápadná, nudná nebo únavná, ale nezbytná. Díky ní se mohou děti vydat do přírody, '
            . 'parta se sejde a nikdo nemusí řešit, jestli je všechno zařízené. Dopad takové práce se nedá spočítat v tabulce, ale je docela skutečný.',
        'Číslo samo o sobě nic neříká. Důležité je, co za ním stojí: lidé, kteří nehledali pochvalu a prostě udělali, co bylo potřeba. '
            . 'Taková zodpovědnost není samozřejmost, a proto za ni stojí poděkovat nahlas.',
    ];

    $text = "**Právě jsme společně splnili {$num}. úkol.**\n\n"
        . $reflections[$idx % count($reflections)] . "\n\n"
        . '**Děkujeme každému z vás.** Za velké úkoly i za ty drobné, kterých si nikdo jiný nevšiml. '
        . 'Kdykoli se nám zdálo, že naše práce zapadla, nezapadla: má dopad, i když ho zrovna nevidíme. '
        . 'A když nás přemáhá únava, je to v pořádku. Dopřejme si chvilku radosti z toho, co se povedlo, '
        . 'a pak půjdeme dál. Společně a každý tempem, které zvládne.';

    $fields = [['name' => '✅ Splněno celkem', 'value' => cz_count($n, 'úkol', 'úkoly', 'úkolů'), 'inline' => true]];
    $helpers = people_who_helped();
    if ($helpers > 0) {
        $fields[] = ['name' => '👥 Zapojilo se', 'value' => cz_count($helpers, 'člověk', 'lidé', 'lidí'), 'inline' => true];
    }
    if ($person) {
        $share = person_share((int) $person['id']);
        if ($share > 0) {
            $fields[] = ['name' => '⭐ Tvůj podíl', 'value' => cz_count($share, 'úkol', 'úkoly', 'úkolů'), 'inline' => true];
        }
    }
    $fields[] = ['name' => '🎯 Příští meta', 'value' => cz_count($n + 100, 'úkol', 'úkoly', 'úkolů'), 'inline' => true];

    $colors = [0x1E9646, 0xF07832, 0xE62355, 0xAFCD32, 0x377D69];   // barvy z manuálu Titia
    return [
        'title'       => $title,
        'description' => $text,
        'color'       => $colors[$idx % count($colors)],
        'fields'      => $fields,
        'footer'      => ['text' => 'PÁCHAT DOBRO 🌲 ' . (string) cfg('app_title', 'Úkolníček')],
        'timestamp'   => (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('Y-m-d\TH:i:s.000\Z'),
    ];
}

/** Pošle oslavu do společného kanálu a soukromě všem, kdo mají Discord ID a soukromé zprávy zapnuté. */
function notify_milestone(int $n): void
{
    $content = '🎉 Máme to!';
    queue_message('channel', '', $content, milestone_embed($n));
    // Společná oslava jde jen lidem vedeným pro celý systém (ne těm, které si někdo zadal jen v jedné kategorii).
    $people = db()->query("SELECT * FROM people WHERE discord_id <> '' AND dm_enabled = 1 AND category_id IS NULL ORDER BY id")->fetchAll();
    foreach ($people as $p) {
        $p['id'] = (int) $p['id'];
        queue_message('dm', $p['discord_id'], $content, milestone_embed($n, $p));
    }
}

/* ------------------------------------------------------------------ */
/*  Osobní milník: každých 500 splněných úkolů jednoho člověka         */
/* ------------------------------------------------------------------ */

/** Kolik úkolů člověk splnil celkem a jak: ['total', 'main' (hlavní pachatel), 'helper' (spolupachatel)]. */
function person_totals(int $personId): array
{
    $st = db()->prepare('SELECT role, COUNT(*) AS c FROM completion_people WHERE person_id = ? GROUP BY role');
    $st->execute([$personId]);
    $out = ['total' => 0, 'main' => 0, 'helper' => 0];
    foreach ($st->fetchAll() as $r) {
        $key = $r['role'] === 'main' ? 'main' : 'helper';
        $out[$key] += (int) $r['c'];
        $out['total'] += (int) $r['c'];
    }
    return $out;
}

/** Pojmenování kulatých milníků (jinak null). */
function personal_big_label(int $n): ?string
{
    return [500 => 'Pětistovka', 1000 => 'Tisícovka', 1500 => 'Tisícpětistovka', 2000 => 'Dvoutisícovka'][$n] ?? null;
}

/**
 * Oslavná zpráva o osobním milníku (Discord embed). $forHonoree = soukromá zpráva samotnému
 * oslavenci (mluví se k němu), jinak se o něm mluví ve třetí osobě. Texty jsou psané tak,
 * aby nebylo nutné hádat rod ani skloňovat jména.
 */
function personal_big_embed(array $person, int $n, bool $forHonoree): array
{
    $num   = number_format($n, 0, ',', "\u{00A0}");
    $name  = (string) $person['name'];
    $label = personal_big_label($n);
    $tot   = person_totals((int) $person['id']);

    if ($forHonoree) {
        $title = ($label ? "🏆 {$label}! " : '🏆 ') . "Tvůj {$num}. splněný úkol";
        $text  = "Právě se ti zapsal **{$num}. splněný úkol**, hlavní i spolupachatelské dohromady.\n\n"
            . 'Za tím číslem je spousta tvého času, pozornosti a trpělivosti, často v chvílích, kdy se vůbec nechtělo, '
            . 'a často tak, že si toho nikdo nevšiml. My jsme si toho všimli. Děkujeme!\n\n'
            . '**Smekáme klobouk.** 👏 Dnes ti tleskáme všichni a tohle číslo ti nikdo nevezme.';
    } else {
        $title = ($label ? "🏆 {$label}! " : '🏆 ') . "{$name}: {$num} splněných úkolů";
        $text  = "**{$name}** má na kontě už **{$num} splněných úkolů**, ať už jako hlavní pachatel, nebo jako spolupachatel.\n\n"
            . 'Za každým z nich je čas, pozornost a trpělivost, často práce, o které ví jen ten, kdo ji dělá, '
            . 'a o které se nemluví, dokud nechybí. Právě na takových lidech všechno drží.\n\n'
            . "**Smekáme a děkujeme, {$name}!** 👏 Tohle si zaslouží, aby o tom věděli všichni.";
    }

    $fields = [['name' => '✅ Splněno celkem', 'value' => cz_count($tot['total'], 'úkol', 'úkoly', 'úkolů'), 'inline' => true]];
    $fields[] = ['name' => '🧭 Jako hlavní pachatel', 'value' => cz_count($tot['main'], 'úkol', 'úkoly', 'úkolů'), 'inline' => true];
    $fields[] = ['name' => '🤝 Jako spolupachatel', 'value' => cz_count($tot['helper'], 'úkol', 'úkoly', 'úkolů'), 'inline' => true];
    $fields[] = ['name' => '🎯 Příští velká meta', 'value' => cz_count($n + PERSONAL_BIG_STEP, 'úkol', 'úkoly', 'úkolů'), 'inline' => true];

    return [
        'title'       => $title,
        'description' => $text,
        'color'       => 0xFFFA00,   // žlutá z manuálu Titia
        'fields'      => $fields,
        'footer'      => ['text' => 'PÁCHAT DOBRO 🌲 ' . (string) cfg('app_title', 'Úkolníček')],
        'timestamp'   => (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('Y-m-d\TH:i:s.000\Z'),
    ];
}

/**
 * Velký osobní milník (každá pětistovka): zpráva do společného kanálu (nebo vlákna – podle nastavení
 * kanálu) a soukromě všem, kdo mají Discord ID a soukromé zprávy zapnuté. Oslavenec dostane vlastní text.
 */
function notify_personal_big(int $personId, int $n): void
{
    $person = get_person($personId);
    if (!$person) {
        return;
    }
    $num   = number_format($n, 0, ',', "\u{00A0}");
    $label = personal_big_label($n);
    $ping  = (bool) cfg('channel_mentions', true);

    $head = $label ? "{$label}!" : "{$num} splněných úkolů!";
    queue_message('channel', '', "🏆👏 {$head} " . mention($person, $ping), personal_big_embed($person, $n, false));

    // Všem lidem vedeným pro celý systém; oslavenec dostane zprávu vždy, i kdyby byl zadaný jen v jedné kategorii.
    $st = db()->prepare("SELECT * FROM people WHERE discord_id <> '' AND dm_enabled = 1 AND (category_id IS NULL OR id = ?) ORDER BY id");
    $st->execute([$personId]);
    $people = $st->fetchAll();
    foreach ($people as $p) {
        $isHim = (int) $p['id'] === $personId;
        queue_message(
            'dm',
            $p['discord_id'],
            $isHim ? "🏆👏 {$head} Tohle je tvůj velký den." : "🏆 Velký den pro {$person['name']}!",
            personal_big_embed($person, $n, $isHim)
        );
    }
}

/* ------------------------------------------------------------------ */
/*  Kontrola smrtolajn: jedno kolečko (cron i automaticky po změně)    */
/* ------------------------------------------------------------------ */

/**
 * Zařadí připomínky smrtolajn a odešle frontu zpráv. Zamyká se, takže se dvě kolečka
 * (cron + akce uživatele) nikdy nepřekryjí a nic se nepošle dvakrát.
 * $minGap > 0: když kolečko běželo před méně než tolika sekundami, přeskočí kontrolu smrtolajn
 * (zprávy ve frontě se odešlou i tak). Vrací ['queued','sent'], nebo null, když jiné kolečko právě běží.
 */
function cron_cycle(bool $force = false, int $minGap = 0): ?array
{
    db();   // vytvoří složku data/
    $lock = @fopen(__DIR__ . '/data/cron.lock', 'c');
    if ($lock && !flock($lock, LOCK_EX | LOCK_NB)) {
        fclose($lock);
        return null;
    }
    try {
        $queued  = 0;
        $backup  = null;
        $summary = false;
        $waiting = 0;
        $weekly  = 0;
        $dbackup = null;
        $cattpl  = 0;
        if ($minGap <= 0 || time() - (int) meta_get('last_cron_ts', '0') >= $minGap) {
            // Kolo 11: šablony kategorií, kterým nadešel den zakládání (před připomínkami, ať se nové úkoly nepřipomínají zbytečně)
            try {
                $cattpl = cattpl_run_due();
            } catch (Throwable $e) {
                error_log('ukolnicek šablony kategorií: ' . $e->getMessage());
            }
            $queued = run_reminders($force);
            meta_set('last_cron_ts', (string) time());
            // Denní záloha databáze a měsíční souhrn (jen do společného kanálu); ani jedno nesmí shodit kolečko.
            try {
                $backup = auto_backup();
            } catch (Throwable $e) {
                error_log('ukolnicek záloha: ' . $e->getMessage());
            }
            try {
                $summary = monthly_summary_run();
            } catch (Throwable $e) {
                error_log('ukolnicek měsíční souhrn: ' . $e->getMessage());
            }
            // Kolo 10: čekání skončilo, týdenní přehledy (kdo si je zapnul) a měsíční záloha jako soubor do kanálu.
            try {
                if ($force || (int) (new DateTimeImmutable('now', tz()))->format('G') >= (int) cfg('reminder_hour', 8)) {
                    $waiting = run_waiting_reminders();
                }
            } catch (Throwable $e) {
                error_log('ukolnicek čekání: ' . $e->getMessage());
            }
            try {
                $weekly = weekly_digest_run();
            } catch (Throwable $e) {
                error_log('ukolnicek týdenní přehled: ' . $e->getMessage());
            }
            try {
                $dbackup = backup_discord_run();
            } catch (Throwable $e) {
                error_log('ukolnicek záloha na Discord: ' . $e->getMessage());
            }
        }
        // Čerstvé úkoly, kterým uplynula doba držení: jedno oznámení o zadání s konečnými údaji (levné, běží při každém průchodu)
        $held = 0;
        try {
            $held = run_held_notices();
        } catch (Throwable $e) {
            error_log('ukolnicek zadržená oznámení: ' . $e->getMessage());
        }
        // Smrtolajny s časem: oznámení v ten čas (kontrola je levná, běží při každém průchodu bez ohledu na odstup); nikdy nesmí shodit kolečko.
        $dueAlerts = 0;
        try {
            $dueAlerts = run_due_time_alerts();
        } catch (Throwable $e) {
            error_log('ukolnicek čas smrtolajny: ' . $e->getMessage());
        }
        // Společný kalendář red flag (Google): srovná se po každé změně a při každém průchodu cronu; nikdy nesmí shodit kolečko.
        $gcal = null;
        try {
            $gcal = gcal_sync();
        } catch (Throwable $e) {
            error_log('ukolnicek kalendář: ' . $e->getMessage());
        }
        // Osobní Google kalendáře (propojené jedním tlačítkem): jen tam, kde se úkoly od posledního srovnání změnily
        $gme = 0;
        try {
            $gme = gme_sync_all();
        } catch (Throwable $e) {
            error_log('ukolnicek osobní kalendáře: ' . $e->getMessage());
        }
        return ['queued' => $queued, 'sent' => flush_outbox(60), 'backup' => $backup, 'summary' => $summary, 'gcal' => $gcal,
            'waiting' => $waiting, 'weekly' => $weekly, 'dbackup' => $dbackup, 'cattpl' => $cattpl, 'gme' => $gme, 'due_alerts' => $dueAlerts, 'held' => $held];
    } finally {
        if ($lock) {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }
}

/* ------------------------------------------------------------------ */
/*  Smrtolajna s časem: oznámení v onu chvíli                          */
/* ------------------------------------------------------------------ */

/**
 * Úkolům, které mají smrtolajnu i s časem, pošle v ten čas (nebo při nejbližším průchodu cronu po něm) soukromou zprávu
 * hlavnímu pachateli i spolupachatelům. Každá smrtolajna se oznámí jednou (úkolu se pamatuje, pro který čas už zpráva odešla;
 * nový čas se ohlásí znovu). Co uplynulo před víc než `due_alert_window_min` minutami (výchozí 360), se jen potichu označí:
 * po výpadku cronu už „právě teď“ neplatí a o zpoždění úkolu dávají vědět denní připomínky.
 * Vrací počet úkolů, o kterých se dalo vědět.
 */
function run_due_time_alerts(?DateTimeImmutable $now = null): int
{
    $pdo    = db();
    $now    = $now ?? new DateTimeImmutable('now', tz());
    $nowS   = $now->format('Y-m-d H:i');
    $oldest = $now->modify('-' . max(5, (int) cfg('due_alert_window_min', 360)) . ' minutes')->format('Y-m-d H:i');
    $st = $pdo->prepare("SELECT id, due_date || ' ' || due_time AS stamp FROM tasks
        WHERE deleted_at IS NULL AND completed_at IS NULL AND due_date IS NOT NULL AND due_time IS NOT NULL AND due_time <> ''
          AND due_date <= ? AND (due_date || ' ' || due_time) <= ? AND COALESCE(due_alert, '') <> (due_date || ' ' || due_time)
          AND category_id NOT IN (SELECT id FROM categories WHERE solved = 1 OR deleted_at IS NOT NULL)
          AND id NOT IN (SELECT task_id FROM held_notices)
        ORDER BY due_date, due_time, id LIMIT 200");
    $st->execute([$now->format('Y-m-d'), $nowS]);
    $mark = $pdo->prepare('UPDATE tasks SET due_alert = ? WHERE id = ?');
    $n    = 0;
    foreach ($st->fetchAll() as $r) {
        $mark->execute([$r['stamp'], (int) $r['id']]);   // nejdřív označit: i kdyby odesílání selhalo, nepošle se to dvakrát
        if ($r['stamp'] < $oldest) {
            continue;
        }
        $task = get_task((int) $r['id']);
        if (!$task) {
            continue;
        }
        $tp   = task_people($task);
        $link = task_link((int) $task['id']);
        $comp = dc_task_components($task);
        foreach ($tp['all'] as $p) {
            $isMain = $tp['assignee'] && $tp['assignee']['id'] === $p['id'];
            $msg = "⏰ **Čas na splnění vypršel:** {$task['title']}\nSmrtolajna byla " . fmt_due($task) . '. Jsi ' . ($isMain ? 'hlavní pachatel' : 'spolupachatel') . '.';
            if ($tp['assignee'] && !$isMain) {
                $msg .= "\nHlavní pachatel: " . $tp['assignee']['name'];
            }
            if ($link) {
                $msg .= "\n" . $link;
            }
            dm_to([$p], $msg, [(int) $task['category_id']], $comp);
        }
        $n++;
    }
    return $n;
}

/* ------------------------------------------------------------------ */
/*  Připomínky smrtolajn (volá cron.php)                               */
/* ------------------------------------------------------------------ */

/**
 * Fáze připomínky pro úkol po smrtolajně ($late = počet dní po smrtolajně, > 0):
 *  - "overdueN"  – prvních pár dní po smrtolajně denně (overdue_max)
 *  - "monthK"    – opakovaná připomínka každých overdue_repeat_days dní (výchozí 30)
 * Vrací null, pokud se v tento den nic připomínat nemá.
 */
function overdue_stage(int $late): ?string
{
    $repeat = (int) cfg('overdue_repeat_days', 30);
    $max    = (int) cfg('overdue_max', 3);
    if ($repeat > 0 && $late >= $repeat) {
        return 'month' . intdiv($late, $repeat);
    }
    if ($max > 0 && $late <= $max) {
        return 'overdue' . $late;
    }
    return null;
}

/**
 * Po zadání úkolu nebo změně smrtolajny už lidé smrtolajnu znají (je v DM i v kanálu),
 * takže připomínky, které by "už měly" přijít, se jen označí jako odeslané.
 */
function cover_reminders(array $task): void
{
    if (empty($task['due_date']) || $task['completed_at'] !== null) {
        return;
    }
    $diff = days_until($task['due_date']);
    $ins  = db()->prepare('INSERT OR IGNORE INTO reminders_sent (task_id, due_date, stage, sent_at) VALUES (?, ?, ?, ?)');
    if ($diff < 0) {
        $stage = overdue_stage(-$diff);
        if ($stage !== null) {
            $ins->execute([$task['id'], $task['due_date'], $stage, now_iso()]);
        }
        return;
    }
    foreach (array_unique(array_map('intval', (array) cfg('reminder_days', [3, 1, 0]))) as $d) {
        if ($d >= $diff) {
            $ins->execute([$task['id'], $task['due_date'], (string) $d, now_iso()]);
        }
    }
}

/** Vrací počet zařazených připomínek. */
function run_reminders(bool $force = false): int
{
    $now = new DateTimeImmutable('now', tz());
    if (!$force && (int) $now->format('G') < (int) cfg('reminder_hour', 8)) {
        return 0;
    }

    $stages = array_values(array_unique(array_map('intval', (array) cfg('reminder_days', [3, 1, 0]))));
    sort($stages);
    $pdo    = db();
    $queued = 0;
    $ping   = (bool) cfg('channel_mentions', true);

    $rows = $pdo->query(
        'SELECT id FROM tasks WHERE completed_at IS NULL AND due_date IS NOT NULL AND deleted_at IS NULL
         AND category_id NOT IN (SELECT id FROM categories WHERE solved = 1)
         AND id NOT IN (SELECT task_id FROM held_notices) ORDER BY due_date, id'   // ve vyřešené kategorii se nepřipomíná; čerstvý úkol, o kterém se ještě neoznámilo, taky ne
    )->fetchAll(PDO::FETCH_COLUMN);

    $soonChannel = [];   // blížící se smrtolajny → kanál
    $lateChannel = [];   // úkoly po smrtolajně → kanál (velké upozornění)
    $perPerson   = [];   // person_id => ['person' => row, 'soon' => [], 'late' => []]
    $mark        = $pdo->prepare('INSERT OR IGNORE INTO reminders_sent (task_id, due_date, stage, sent_at) VALUES (?, ?, ?, ?)');
    $check       = $pdo->prepare('SELECT 1 FROM reminders_sent WHERE task_id = ? AND due_date = ? AND stage = ?');

    foreach ($rows as $id) {
        $task = get_task((int) $id);
        if (!$task) {
            continue;
        }
        $diff  = days_until($task['due_date']);
        $stage = null;

        if ($diff < 0) {
            $stage = overdue_stage(-$diff);
        } else {
            foreach ($stages as $d) {
                if ($d >= $diff) {
                    $stage = (string) $d;
                    break;
                }
            }
        }
        if ($stage === null) {
            continue;
        }
        $check->execute([$task['id'], $task['due_date'], $stage]);
        if ($check->fetchColumn()) {
            continue;
        }

        $tp   = task_people($task);
        $link = task_link($task['id']);

        if ($diff < 0) {
            $late = -$diff;
            $days = $late . ($late === 1 ? ' den' : ($late <= 4 ? ' dny' : ' dní'));
            // Kanál: velké upozornění, každý úkol jako samostatný výrazný blok
            $block = "## 🔴 {$task['title']}\n"
                . ($tp['all'] ? 'Pachatelé: ' . people_line($tp['all'], $ping) : '**Bez pachatele!**')
                . "\nSmrtolajna byla " . fmt_due($task) . " – **{$days} po smrtolajně**"
                . ($link ? "\n" . $link : '');
            $lateChannel[] = ['t' => $block, 'id' => (int) $task['id']];

            // DM: každému pachateli
            foreach ($tp['all'] as $p) {
                $role = ($tp['assignee'] && $tp['assignee']['id'] === $p['id']) ? 'hlavní pachatel' : 'spolupachatel';
                $line = "🔴 **{$task['title']}** – smrtolajna byla " . fmt_due($task)
                    . " (**{$days} po smrtolajně**) · {$role}" . ($link ? ' ' . $link : '');
                $perPerson[$p['id']]['person'] = $p;
                $perPerson[$p['id']]['late'][] = ['t' => $line, 'id' => (int) $task['id']];
                $perPerson[$p['id']]['cats'][] = (int) $task['category_id'];
            }
        } else {
            $icon  = $diff === 0 ? '🔥' : '⏰';
            $short = "{$icon} **{$task['title']}** – smrtolajna " . rel_days($diff) . ' (' . fmt_due($task) . ')';
            if (!$tp['all']) {
                $soonChannel[] = ['t' => $short . ' · bez pachatele', 'id' => (int) $task['id']];
            } else {
                $soonChannel[] = ['t' => $short . ' · ' . people_line($tp['all'], $ping), 'id' => (int) $task['id']];
                foreach ($tp['all'] as $p) {
                    $role = ($tp['assignee'] && $tp['assignee']['id'] === $p['id']) ? 'hlavní pachatel' : 'spolupachatel';
                    $perPerson[$p['id']]['person'] = $p;
                    $perPerson[$p['id']]['soon'][] = ['t' => $short . ' · ' . $role . ($link ? ' ' . $link : ''), 'id' => (int) $task['id']];
                    $perPerson[$p['id']]['cats'][] = (int) $task['category_id'];
                }
            }
        }
        $mark->execute([$task['id'], $task['due_date'], $stage, now_iso()]);
        $queued++;
    }

    // Jedna souhrnná DM pro každého člověka: nejdřív to, co je po smrtolajně
    foreach ($perPerson as $pp) {
        $lines = [];
        if (!empty($pp['late'])) {
            $lines[] = ['t' => '## 🔴 Úkoly po smrtolajně', 'id' => null];
            $lines = array_merge($lines, $pp['late']);
        }
        if (!empty($pp['soon'])) {
            if ($lines) {
                $lines[] = ['t' => '', 'id' => null];
            }
            $lines[] = ['t' => '**⏰ Blíží se smrtolajna**', 'id' => null];
            $lines = array_merge($lines, $pp['soon']);
        }
        $access = project_access_block($pp['cats'] ?? [], $pp['person']);   // heslo k projektu a odkaz: ke každé zprávě zvlášť
        foreach (chunk_lines_ids('**Připomínka úkolů**', $lines, mb_strlen($access)) as $ch) {
            dm_to([$pp['person']], $ch['text'] . $access, [], dc_select_done($ch['ids']));
        }
    }

    // Kanál 1: velké upozornění na zpožděné úkoly
    if ($lateChannel) {
        $header = "# 🚨🚨 ÚKOLY PO SMRTOLAJNĚ 🚨🚨\n**Tyto úkoly nebyly splněny včas – prosím vyřešit nebo domluvit novou smrtolajnu.**";
        foreach (chunk_lines_ids($header, $lateChannel) as $ch) {
            queue_message('channel', '', $ch['text'], null, dc_select_done($ch['ids']));
        }
    }
    // Kanál 2: souhrn blížících se smrtolajn
    if ($soonChannel) {
        foreach (chunk_lines_ids('**⏰ Smrtolajny úkolů**', $soonChannel) as $ch) {
            queue_message('channel', '', $ch['text'], null, dc_select_done($ch['ids']));
        }
    }
    return $queued;
}

/**
 * Jako chunk_lines, ale řádky jsou ['t' => text, 'id' => číslo úkolu|null]. Vrací zprávy ['text', 'ids']: čísla úkolů, které
 * jsou v dané zprávě (pro výběr „Hotovo“; nejvýš 25 na zprávu, víc se rozdělí).
 */
function chunk_lines_ids(string $header, array $lines, int $reserve = 0): array
{
    $chunks = [];
    $cur    = $header;
    $ids    = [];
    $limit  = max(600, 1900 - $reserve);
    foreach ($lines as $l) {
        $full = mb_strlen($cur) + mb_strlen($l['t']) + 2 > $limit || ($l['id'] !== null && count($ids) >= DC_SELECT_MAX);
        if ($full) {
            $chunks[] = ['text' => $cur, 'ids' => $ids];
            $cur      = $header . ' (pokračování)';
            $ids      = [];
        }
        $cur .= "\n" . $l['t'];
        if ($l['id'] !== null) {
            $ids[] = (int) $l['id'];
        }
    }
    $chunks[] = ['text' => $cur, 'ids' => $ids];
    return $chunks;
}

/** Rozdělí řádky do zpráv do ~1900 znaků ($reserve znaků se nechá volných na to, co se ke zprávě ještě připojí). */
function chunk_lines(string $header, array $lines, int $reserve = 0): array
{
    $chunks = [];
    $cur    = $header;
    $limit  = max(600, 1900 - $reserve);
    foreach ($lines as $l) {
        if (mb_strlen($cur) + mb_strlen($l) + 2 > $limit) {
            $chunks[] = $cur;
            $cur      = $header . ' (pokračování)';
        }
        $cur .= "\n" . $l;
    }
    $chunks[] = $cur;
    return $chunks;
}

/* ------------------------------------------------------------------ */
/*  Opakování: zpráva o nové smrtolajně                                */
/* ------------------------------------------------------------------ */

/** Splněný opakovaný úkol vyrobil další: zpráva do kanálu a soukromě řešitelům. */
function notify_recurring(array $old, array $new): void
{
    $tp    = task_people($new);
    $link  = task_link((int) $new['id']);
    $label = recur_label((int) $new['recur_every'], (string) $new['recur_unit']);
    $line  = "🔁 **Opakuje se:** {$new['title']}\nDalší smrtolajna " . fmt_due($new) . " ({$label}).";
    if ($tp['assignee']) {
        $line .= "\nHlavní pachatel: " . mention($tp['assignee'], (bool) cfg('channel_mentions', true));
    }
    if ($tp['helpers']) {
        $line .= "\nSpolupachatelé: " . people_line($tp['helpers'], (bool) cfg('channel_mentions', true));
    }
    if ($link) {
        $line .= "\n" . $link;
    }
    queue_message('channel', '', $line, null, dc_task_components($new));
    $dm = "🔁 **Opakovaný úkol je zase tady:** {$new['title']}\nSmrtolajna " . fmt_due($new) . " ({$label})."
        . ($link ? "\n" . $link : '');
    dm_to($tp['all'], $dm, [(int) $new['category_id']], dc_task_components($new));
}

/* ------------------------------------------------------------------ */
/*  Měsíční souhrn do společného kanálu                                */
/* ------------------------------------------------------------------ */

function month_name_cs(int $m): string
{
    return ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'][max(1, min(12, $m)) - 1];
}

/** Čísla za jeden měsíc ($key = 'RRRR-MM') pro souhrn. Jména jen textem, nikdo se nepinguje. */
function monthly_summary_data(string $key): array
{
    $pdo   = db();
    $first = new DateTimeImmutable($key . '-01 00:00:00', tz());
    $from  = $first->format('Y-m-d H:i:s');
    $to    = $first->modify('+1 month')->format('Y-m-d H:i:s');
    $pfrom = $first->modify('-1 month')->format('Y-m-d H:i:s');
    $one   = function (string $sql, array $args = []) use ($pdo) {
        $st = $pdo->prepare($sql);
        $st->execute($args);
        return (int) $st->fetchColumn();
    };
    $live = 'deleted_at IS NULL AND completed_at IS NULL AND category_id NOT IN (SELECT id FROM categories WHERE solved = 1 OR deleted_at IS NOT NULL)';
    $today = (new DateTimeImmutable('today', tz()))->format('Y-m-d');
    $d = [
        'key'      => $key,
        'label'    => month_name_cs((int) $first->format('n')) . ' ' . $first->format('Y'),
        'done'     => $one('SELECT COUNT(*) FROM completions WHERE completed_at >= ? AND completed_at < ?', [$from, $to]),
        'done_prev' => $one('SELECT COUNT(*) FROM completions WHERE completed_at >= ? AND completed_at < ?', [$pfrom, $from]),
        'created'  => $one('SELECT COUNT(*) FROM tasks WHERE deleted_at IS NULL AND created_at >= ? AND created_at < ?', [$from, $to]),
        'open'     => $one('SELECT COUNT(*) FROM tasks WHERE ' . $live),
        'overdue'  => $one('SELECT COUNT(*) FROM tasks WHERE ' . $live . ' AND due_date IS NOT NULL AND due_date < ?', [$today]),
        'doing'    => $one('SELECT COUNT(*) FROM tasks WHERE ' . $live . ' AND in_progress = 1'),
        'red'      => $one('SELECT COUNT(*) FROM tasks WHERE ' . $live . ' AND red_flag = 1'),
        'people'   => [],
        'cats'     => [],
        'soon'     => [],
    ];
    $st = $pdo->prepare('SELECT MAX(cp.person_name) AS name, COUNT(*) AS n FROM completion_people cp JOIN completions c ON c.id = cp.completion_id
        WHERE c.completed_at >= ? AND c.completed_at < ? GROUP BY cp.person_id ORDER BY n DESC, name COLLATE NOCASE LIMIT 5');
    $st->execute([$from, $to]);
    $d['people'] = array_map(fn($r) => ['name' => (string) $r['name'], 'n' => (int) $r['n']], $st->fetchAll());
    $st = $pdo->prepare("SELECT category_name AS name, COUNT(*) AS n FROM completions WHERE completed_at >= ? AND completed_at < ? AND category_name <> ''
        GROUP BY category_name ORDER BY n DESC, name COLLATE NOCASE LIMIT 3");
    $st->execute([$from, $to]);
    $d['cats'] = array_map(fn($r) => ['name' => (string) $r['name'], 'n' => (int) $r['n']], $st->fetchAll());
    // nejbližší smrtolajny (od dneška dál, bez těch po termínu – ty jsou v počtu „po smrtolajně“)
    $st = $pdo->prepare('SELECT id, title, due_date, assignee_id FROM tasks WHERE ' . $live . ' AND due_date IS NOT NULL AND due_date >= ? ORDER BY due_date, id LIMIT 5');
    $st->execute([$today]);
    foreach ($st->fetchAll() as $r) {
        $p = get_person($r['assignee_id'] === null ? null : (int) $r['assignee_id']);
        $d['soon'][] = ['title' => (string) $r['title'], 'due' => (string) $r['due_date'], 'who' => $p ? (string) $p['name'] : ''];
    }
    return $d;
}

function monthly_summary_embed(array $d): array
{
    $fields = [];
    $diff   = $d['done'] - $d['done_prev'];
    $fields[] = ['name' => '✅ Napácháno', 'value' => cz_count($d['done'], 'úkol', 'úkoly', 'úkolů')
        . ($d['done_prev'] > 0 || $d['done'] > 0 ? ' (měsíc předtím ' . $d['done_prev'] . ($diff > 0 ? ', o ' . $diff . ' víc' : ($diff < 0 ? ', o ' . (-$diff) . ' míň' : ', stejně')) . ')' : ''), 'inline' => true];
    $fields[] = ['name' => '🆕 Nově zadáno', 'value' => cz_count($d['created'], 'úkol', 'úkoly', 'úkolů'), 'inline' => true];
    $fields[] = ['name' => '📋 Čeká na napáchání', 'value' => cz_count($d['open'], 'úkol', 'úkoly', 'úkolů'), 'inline' => true];
    if ($d['doing'] > 0) {
        $fields[] = ['name' => '🛠️ Páchání dobra probíhá', 'value' => cz_count($d['doing'], 'úkol', 'úkoly', 'úkolů'), 'inline' => true];
    }
    $fields[] = ['name' => '⏰ Po smrtolajně', 'value' => $d['overdue'] > 0 ? cz_count($d['overdue'], 'úkol', 'úkoly', 'úkolů') : 'nic, bravo!', 'inline' => true];
    if ($d['red'] > 0) {
        $fields[] = ['name' => '🚩 Red flag', 'value' => cz_count($d['red'], 'důležitý úkol čeká', 'důležité úkoly čekají', 'důležitých úkolů čeká'), 'inline' => true];
    }
    if ($d['people']) {
        $lines = [];
        foreach ($d['people'] as $i => $p) {
            $lines[] = ($i + 1) . '. ' . $p['name'] . ' – ' . $p['n'];
        }
        $fields[] = ['name' => '🏅 Nejvíc napáchali', 'value' => mb_substr(implode("\n", $lines), 0, 1000), 'inline' => false];
    }
    if ($d['cats']) {
        $fields[] = ['name' => '🌲 Nejvíc se dařilo v', 'value' => mb_substr(implode(', ', array_map(fn($c) => $c['name'] . ' (' . $c['n'] . ')', $d['cats'])), 0, 1000), 'inline' => false];
    }
    if ($d['soon']) {
        $lines = [];
        foreach ($d['soon'] as $s) {
            $t = mb_strlen($s['title']) > 60 ? mb_substr($s['title'], 0, 59) . '…' : $s['title'];
            $lines[] = fmt_date($s['due']) . ' – ' . $t . ($s['who'] !== '' ? ' (' . $s['who'] . ')' : '');
        }
        $fields[] = ['name' => '📅 Nejbližší smrtolajny', 'value' => mb_substr(implode("\n", $lines), 0, 1000), 'inline' => false];
    }
    $text = $d['done'] > 0
        ? 'Za ' . $d['label'] . ' jste napáchali ' . cz_count($d['done'], 'splněný úkol', 'splněné úkoly', 'splněných úkolů') . '. Dobrá práce! 🌲'
        : 'Za ' . $d['label'] . ' se nenapáchalo nic. Příště to napravíme. 🦥';
    return [
        'title'       => '📊 Měsíční souhrn: ' . $d['label'],
        'description' => $text,
        'color'       => 0x377D69,
        'fields'      => $fields,
        'footer'      => ['text' => 'PÁCHAT DOBRO 🌲 ' . (string) cfg('app_title', 'Úkolníček')],
        'timestamp'   => (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('Y-m-d\TH:i:s.000\Z'),
    ];
}

/**
 * Jednou za měsíc (po začátku nového měsíce) pošle do SPOLEČNÉHO kanálu souhrn minulého měsíce. Nikdy ne do soukromých zpráv.
 * První spuštění po nahrání funkce nic zpětně neposílá (kromě prvních dnů měsíce), další souhrn přijde první den nového měsíce.
 * $force = pošle souhrn minulého měsíce hned (cron.php --souhrn). Vypíná se: 'monthly_summary' => false.
 * Vrací true, když se souhrn zařadil k odeslání.
 */
function monthly_summary_run(bool $force = false, ?DateTimeImmutable $now = null): bool
{
    if (!$force && !cfg('monthly_summary', true)) {
        return false;
    }
    $now  = $now ?? new DateTimeImmutable('now', tz());
    $key  = $now->modify('first day of last month')->format('Y-m');
    $last = meta_get('monthly_summary_last', '');
    if (!$force) {
        if ($last === '') {
            if ((int) $now->format('j') > 3) {
                meta_set('monthly_summary_last', $key);   // uprostřed měsíce se nic zpětně neposílá
                return false;
            }
        } elseif ($last >= $key) {
            return false;
        }
        if ((int) $now->format('G') < (int) cfg('reminder_hour', 8)) {
            return false;   // ne o půlnoci, ať souhrn přijde ve stejnou dobu jako připomínky
        }
    }
    meta_set('monthly_summary_last', $key);
    queue_message('channel', '', '📊 Měsíční souhrn', monthly_summary_embed(monthly_summary_data($key)));
    return true;
}
