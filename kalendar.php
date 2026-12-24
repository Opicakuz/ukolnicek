<?php
/**
 * Úkolníček – odběr kalendáře (ICS).
 *
 *   https://tvuj-web.cz/zmrt/kalendar.php?t=TAJNÝ_KLÍČ
 *
 * Adresu si každý vedoucí (a superadmin) vytvoří v patičce úkolníčku („Kalendář“). Klíč je dlouhé náhodné číslo, kdo ho zná,
 * kalendář vidí (jen čte, nic změnit nemůže). Kalendářové aplikace (Google, Apple, Outlook) si ho stahují samy a občas obnovují.
 * Přihlašovat se tu nejde ani nemusí – proto musí být tahle jedna adresa u Cloudflare Access ve výjimce (Bypass), viz README.
 */
require_once __DIR__ . '/lib.php';

header('X-Robots-Tag: noindex, nofollow');

$t = (string) ($_GET['t'] ?? '');
if (!preg_match('/^[a-f0-9]{32}$/', $t)) {
    http_response_code(404);
    header('Content-Type: text/plain; charset=utf-8');
    exit("Kalendář neexistuje.\n");
}

try {
    $feed = cal_feed_by_token($t);
    if (!$feed) {
        http_response_code(404);
        header('Content-Type: text/plain; charset=utf-8');
        exit("Kalendář neexistuje.\n");
    }
    // Poznamenat poslední stažení (nejvýš jednou za minutu, ať se zbytečně nepíše do databáze).
    $last = $feed['last_fetch_at'] ? strtotime((string) $feed['last_fetch_at']) : 0;
    if (time() - (int) $last >= 60) {
        db()->prepare('UPDATE cal_feeds SET last_fetch_at = ? WHERE id = ?')->execute([now_iso(), (int) $feed['id']]);
    }
    $ics  = build_ics($feed);
    $etag = '"' . md5($ics) . '"';
    header('Content-Type: text/calendar; charset=utf-8');
    header('Content-Disposition: inline; filename="zmrt.ics"');
    header('Cache-Control: private, max-age=300');
    header('ETag: ' . $etag);
    if (trim((string) ($_SERVER['HTTP_IF_NONE_MATCH'] ?? '')) === $etag) {
        http_response_code(304);
        exit;
    }
    echo $ics;
} catch (Throwable $e) {
    error_log('ukolnicek kalendář: ' . $e->getMessage());
    http_response_code(500);
    header('Content-Type: text/plain; charset=utf-8');
    echo "Kalendář se nepodařilo vytvořit.\n";
}
