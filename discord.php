<?php
/**
 * Úkolníček – příjem kliknutí z Discordu (tlačítka „Hotovo“ / „Znovu otevřít“ a výběry ve zprávách).
 *
 * Tuhle adresu vložíš v Discord Developer Portalu: aplikace → General Information → „Interactions Endpoint URL“:
 *   https://tvoje-adresa/ukolnicek/discord.php
 * Veřejný klíč aplikace (Public Key) z téže stránky patří do config.php jako 'discord_public_key'.
 * Za Cloudflare Access musí mít discord.php výjimku (Bypass): Discord se nepřihlašuje. Pravost každého požadavku
 * ověřuje podpis od Discordu (bez správného podpisu se nic neprovede).
 */
require_once __DIR__ . '/notify.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    http_response_code(405);
    exit(json_encode(['error' => 'Jen POST od Discordu.']));
}
$t0   = (float) ($_SERVER['REQUEST_TIME_FLOAT'] ?? microtime(true));   // od příchodu požadavku na server (ne od spuštění tohohle skriptu)
$body = (string) file_get_contents('php://input');
$probe = ($_SERVER['HTTP_USER_AGENT'] ?? '') === 'zmrt-probe' || isset($_SERVER['HTTP_X_ZMRT_PROBE']);   // zkouška adresy z okna Discord (dc_probe_endpoint), ne Discord
$sigWhy = dc_signature_problem($body, (string) ($_SERVER['HTTP_X_SIGNATURE_ED25519'] ?? ''), (string) ($_SERVER['HTTP_X_SIGNATURE_TIMESTAMP'] ?? ''));
if ($sigWhy !== '') {
    try {
        dc_hit_log($probe ? 'zkouška adresy' : 'podpis', $sigWhy, (int) round((microtime(true) - $t0) * 1000), $probe);
    } catch (Throwable $e) {
        error_log('ukolnicek discord deník: ' . $e->getMessage());
    }
    http_response_code(401);
    exit(json_encode(['error' => 'invalid request signature']));
}
$in = json_decode($body, true);
if (!is_array($in)) {
    http_response_code(400);
    exit(json_encode(['error' => 'Neplatné tělo požadavku.']));
}

// Discord čeká na odpověď jen 3 sekundy (pak hlásí „Aplikace neodpověděla včas“): na zamčenou databázi se tu nečeká dlouho.
try {
    db()->exec('PRAGMA busy_timeout = 2000');
    $out = dc_handle_interaction($in);
} catch (Throwable $e) {
    error_log('ukolnicek discord: ' . $e->getMessage());
    $out = dc_ephemeral('Něco se pokazilo, zkus to prosím znovu nebo to udělej přímo v úkolníčku.');
}
$json = json_encode($out, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
// Do deníku (okno Discord ukáže, kdy kliknutí přišlo a jak rychle se odpovědělo); zapíše se až po odeslání odpovědi.
$hitCid  = (string) ($in['data']['custom_id'] ?? '');
$hitKind = ((int) ($in['type'] ?? 0)) === 1 ? 'ping' : ($hitCid === 'zt' ? 'zkouška tlačítka' : (in_array($hitCid, ['zdl', 'zrl'], true) ? 'výběr' : 'tlačítko'));
$hitDet  = ($hitCid !== '' ? $hitCid . ' ' : '') . '→ odpověď typu ' . (int) ($out['type'] ?? 0) . (((int) ($out['data']['flags'] ?? 0)) & 64 ? ' (jen pro něj)' : '');
$hitOk   = !isset($e);   // výjimka při zpracování
$hitMs   = (int) round((microtime(true) - $t0) * 1000);

// Odpověď musí dojít Discordu do 3 sekund. Zprávy do kanálu, kalendář a spol. se odešlou až potom, ale jen tam, kde server odpověď opravdu
// pustí ven před koncem skriptu (PHP-FPM, LiteSpeed). Jinde (CGI, FastCGI přes mod_fcgid, mod_php za proxy) by se na odeslání čekalo
// a Discord by kliknutí označil za nezodpovězené – tam se práce přenechá cron.php, který se spustí vedle (`kick_background_cron`),
// a když to nejde (chybí `cron_key`/`base_url`), pošle zprávy nejbližší cron nebo nejbližší práce v úkolníčku.
register_shutdown_function(function () {
    ignore_user_abort(true);
    @set_time_limit(90);
    $released = false;
    if (function_exists('fastcgi_finish_request')) {
        fastcgi_finish_request();
        $released = true;
    } elseif (function_exists('litespeed_finish_request')) {
        litespeed_finish_request();
        $released = true;
    } else {
        while (ob_get_level() > 0) {
            @ob_end_flush();
        }
        @flush();
    }
    try {
        global $hitKind, $hitDet, $hitMs, $hitOk;
        dc_hit_log($hitKind, $hitDet, $hitMs, $hitOk);
    } catch (Throwable $e) {
        error_log('ukolnicek discord deník: ' . $e->getMessage());
    }
    try {
        if (!$released) {
            kick_background_cron();
            return;
        }
        $r = cfg('auto_cron', true) ? cron_cycle(false, (int) cfg('auto_cron_gap', 60)) : null;
        if ($r === null) {
            flush_outbox(40);
            if (cfg('auto_cron', true)) {
                gcal_sync();
            }
        }
    } catch (Throwable $e) {
        error_log('ukolnicek discord po odpovědi: ' . $e->getMessage());
    }
});

http_response_code(200);
header('Content-Length: ' . strlen($json));
header('Connection: close');
echo $json;
if (function_exists('ob_get_level')) {
    while (ob_get_level() > 0) {
        @ob_end_flush();
    }
}
flush();
