<?php
/**
 * Úkolníček – plánovaná úloha.
 *
 * Spouštěj ji pravidelně (doporučeno každých 15–60 minut):
 *   CLI cron:   php /cesta/k/ukolnicek/cron.php
 *   Web cron:   https://tvuj-web.cz/ukolnicek/cron.php?key=TVUJ_CRON_KEY
 *
 * Co dělá:
 *   1) od nastavené hodiny (reminder_hour) zařadí připomínky blížících se smrtolajn
 *   2) odešle všechny čekající zprávy (včetně těch, které dřív selhaly)
 *   3) připomene úkoly, kde skončilo čekání, pošle týdenní přehledy (komu je zapnul) a v novém měsíci zálohu na Discord
 *
 * Totéž se navíc spouští samo po každé změně v úkolníčku a po přihlášení (viz api.php, auto_cron),
 * takže cron slouží hlavně jako pojistka na dny, kdy do úkolníčku nikdo nezajde.
 */
require_once __DIR__ . '/notify.php';

$isCli = PHP_SAPI === 'cli';

if (!$isCli) {
    ignore_user_abort(true);   // volající (třeba kliknutí z Discordu, viz kick_background_cron) se odpojí hned, my doběhneme
    @set_time_limit(120);
    header('Content-Type: text/plain; charset=utf-8');
    $key   = (string) cfg('cron_key', '');
    $given = (string) ($_GET['key'] ?? '');
    if ($key === '' || !hash_equals($key, $given)) {
        http_response_code(403);
        exit("Přístup odepřen.\n");
    }
}

$force = $isCli && in_array('--force', $argv ?? [], true);

try {
    // Ruční spuštění z příkazové řádky: php cron.php --souhrn (hned pošle měsíční souhrn do kanálu), php cron.php --zaloha (hned zazálohuje databázi), php cron.php --kalendar (hned srovná společný kalendář red flag), php cron.php --zaloha-discord (hned pošle zašifrovanou zálohu do kanálu), php cron.php --tyden (hned pošle týdenní přehledy všem, kdo je mají zapnuté)
    if ($isCli && in_array('--souhrn', $argv ?? [], true)) {
        echo monthly_summary_run(true) ? "měsíční souhrn zařazen k odeslání\n" : "měsíční souhrn se nezařadil\n";
    }
    if ($isCli && in_array('--zaloha', $argv ?? [], true)) {
        $b = auto_backup(true);
        echo $b !== null ? "záloha: data/{$b}\n" : "zálohu se nepovedlo vytvořit\n";
    }
    if ($isCli && in_array('--kalendar', $argv ?? [], true)) {
        $g = gcal_sync(true);
        echo $g === null ? "společný kalendář není napojený (nebo právě běží jiný zápis)\n"
            : ($g['error'] !== '' ? "společný kalendář: CHYBA – {$g['error']}\n" : "společný kalendář: vloženo {$g['added']}, upraveno {$g['updated']}, smazáno {$g['deleted']}\n");
    }
    if ($isCli && in_array('--zaloha-discord', $argv ?? [], true)) {
        $b = backup_discord_run(true);
        echo 'záloha na Discord: ' . ($b['ok'] ? '' : 'CHYBA – ') . $b['msg'] . "\n";
    }
    if ($isCli && in_array('--tyden', $argv ?? [], true)) {
        echo 'týdenní přehled (hned, všem, kdo ho mají zapnutý): ' . weekly_digest_all_now() . " zpráv zařazeno\n";
    }
    // ?bg=1 = spuštění „na pozadí“ po kliknutí z Discordu: stačí pošta a kalendář, těžké denní věci se nezdržují (jako po změně v úkolníčku)
    $r = cron_cycle($force, !$isCli && isset($_GET['bg']) ? (int) cfg('auto_cron_gap', 60) : 0);
    if ($r === null) {
        echo date('d. m. Y, H:i:s') . " právě běží jiná kontrola smrtolajn, tahle se přeskočila\n";
    } else {
        echo date('d. m. Y, H:i:s') . " připomínek zařazeno: {$r['queued']}, zpráv odesláno: {$r['sent']}"
            . ($r['backup'] ? ", záloha: data/{$r['backup']}" : '') . ($r['summary'] ? ', měsíční souhrn zařazen' : '')
            . (!empty($r['due_alerts']) ? ", čas smrtolajny vypršel u úkolů: {$r['due_alerts']}" : '')
            . (!empty($r['held']) ? ", oznámeno zadání nových úkolů: {$r['held']}" : '')
            . (!empty($r['waiting']) ? ", čekání skončilo u úkolů: {$r['waiting']}" : '') . (!empty($r['weekly']) ? ", týdenních přehledů: {$r['weekly']}" : '')
            . (!empty($r['dbackup']['sent']) ? ', záloha na Discord zařazena' : '')
            . (is_array($r['gcal'] ?? null) ? ($r['gcal']['error'] !== '' ? ', kalendář: CHYBA – ' . $r['gcal']['error']
                : ', kalendář: +' . $r['gcal']['added'] . ' ~' . $r['gcal']['updated'] . ' −' . $r['gcal']['deleted']) : '') . "\n";
    }
} catch (Throwable $e) {
    http_response_code(500);
    error_log('ukolnicek cron: ' . $e->getMessage());
    echo 'Chyba: ' . $e->getMessage() . "\n";
}
