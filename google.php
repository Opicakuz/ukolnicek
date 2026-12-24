<?php
/**
 * Úkolníček – návrat z přihlášení u Googlu (propojení s vlastním Google účtem).
 *
 * Sem Google vrací prohlížeč po přihlášení (adresa je v Google Cloud mezi „Authorized redirect URIs“). Běží v prohlížeči
 * přihlášeného člověka (se stejnou relací jako úkolníček), takže Cloudflare Access se tu obcházet nemusí.
 * Po dokončení se člověk vrací do úkolníčku (?gl=ok / ?gl=err, text chyby se předá přes relaci).
 */
require_once __DIR__ . '/gme.php';

zmrt_session_start();
header('Cache-Control: no-store');
header('X-Robots-Tag: noindex, nofollow');

function gl_back(string $res, string $msg = ''): void
{
    $_SESSION['gme_flash'] = ['r' => $res, 'm' => $msg];
    session_write_close();
    header('Location: ' . app_base_url() . '/?gl=' . $res);
    exit;
}

$st = $_SESSION['gme_state'] ?? null;
unset($_SESSION['gme_state']);   // stav platí jednou
if (empty($_SESSION['auth'])) {
    gl_back('err', 'Nejsi přihlášen:a do úkolníčku. Přihlas se a zkus propojení znovu.');
}
if (!is_array($st) || (int) ($st['exp'] ?? 0) < time() || !hash_equals((string) ($st['t'] ?? ''), (string) ($_GET['state'] ?? ''))) {
    gl_back('err', 'Propojení vypršelo nebo se nepovedlo ověřit. Začni znovu tlačítkem v okně Kalendář.');
}
if (!empty($_GET['error'])) {
    gl_back('err', $_GET['error'] === 'access_denied' ? 'Přístup jsi v Googlu nepovolil:a, takže se nic nepropojilo.' : 'Google propojení nedokončil (' . preg_replace('/[^a-z_ ]/i', '', (string) $_GET['error']) . ').');
}
$code = (string) ($_GET['code'] ?? '');
if ($code === '') {
    gl_back('err', 'Google nevrátil kód k propojení.');
}
try {
    [$ok, $err] = gme_connect((string) $st['a'], $code);
} catch (Throwable $e) {
    error_log('ukolnicek google propojení: ' . $e->getMessage());
    gl_back('err', 'Propojení se nepovedlo (chyba serveru).');
}
gl_back($ok ? 'ok' : 'err', $ok ? '' : $err);
