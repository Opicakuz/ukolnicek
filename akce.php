<?php
/**
 * Úkolníček – kolo 10: akce a balíčky úkolů podle data akce, vyhodnocení po akci, „čeká na někoho“,
 * hromadné zadání ze zápisu schůzky a předání agendy. Zprávy na Discord jsou v notify.php.
 */
require_once __DIR__ . '/lib.php';

const EVENT_NAME_MAX   = 120;
const EVENT_NOTE_MAX   = 2000;
const EVENT_RETRO_MAX  = 3000;
const PACK_MAX         = 20;
const PACK_ITEMS_MAX   = 60;
const PACK_SUBS_MAX    = 15;
const BULK_MAX         = 60;
const WAITING_MAX      = 120;
const EVENT_DAYS_LIMIT = 800;   // o kolik dní před / po akci smí být smrtolajna balíčkové položky

/* ------------------------------------------------------------------ */
/*  Balíčky úkolů pro akce                                             */
/* ------------------------------------------------------------------ */

/** Dva výchozí balíčky; jsou jen vzor, vedoucí si je upraví nebo smaže. */
function pack_default_seeds(): array
{
    $i = function (string $title, int $days, string $anchor = 'start', string $desc = '', array $subs = [], bool $red = false, bool $retro = false): array {
        return ['title' => $title, 'description' => $desc, 'subs' => $subs, 'days' => $days, 'anchor' => $anchor, 'red_flag' => $red, 'retro' => $retro];
    };
    return [
        ['name' => 'Letní tábor', 'items' => [
            $i('Rezervovat tábořiště a podepsat smlouvu s majitelem', -150, 'start', 'Domluvit termín, cenu a podmínky (voda, WC, oheň) a smlouvu.'),
            $i('Sestavit vedoucí tým a rozdělit role', -120, 'start', '', ['Hlavní vedoucí', 'Zdravotník', 'Hospodář', 'Kuchaři', 'Vedoucí družin / programu']),
            $i('Zajistit zdravotníka akce', -90, 'start', 'Zdravotník musí mít zákonem stanovenou kvalifikaci (např. kurz zdravotníka zotavovacích akcí) a být dosažitelný 24 hodin denně. Ověř, že ji má platnou.', ['Ověřit kvalifikaci', 'Domluvit se na celém termínu tábora']),
            $i('Rozeslat přihlášky a informace rodičům', -75, 'start', '', ['Přihláška', 'Informační dopis (co s sebou, doprava, kontakty)', 'Termín odevzdání přihlášek']),
            $i('Vybrat zálohy od rodičů a zaplatit zálohu za tábořiště', -60),
            $i('Zajistit pojištění a dopravu', -60, 'start', '', ['Pojištění', 'Doprava věcí', 'Doprava dětí']),
            $i('Rozbor pitné vody (jen při vlastním zdroji)', -45, 'start', 'Při vlastním zdroji vody se k ohlášení přikládá rozbor jakosti pitné vody, který není starší tří měsíců. Při jiném zdroji úkol smaž.'),
            $i('Sepsat program tábora a rozdělit vedoucí', -35),
            $i('Ohlásit akci krajské hygienické stanici', -30, 'start',
                'Podle podkladů hygienické stanice (2022) se zotavovací akce ohlašuje nejpozději měsíc před zahájením. Ověř si aktuální znění pravidel a jestli se vztahují na tvoji akci.',
                ['Termín a místo konání', 'Počet dětí (v každém běhu)', 'Zajištění pitné vody a stravování', 'Kontakt na odpovědnou osobu', 'Rozbor vody (je-li vlastní zdroj)'], true),
            $i('Jídelníček a plán nákupů', -21, 'start', 'Na jídelníčku se podílí zdravotník.'),
            $i('Zkontrolovat zdravotní průkazy kuchařů', -21),
            $i('Vybrat od rodičů posudky o zdravotní způsobilosti', -14, 'start',
                'Posudek vydává registrující lékař pro děti a dorost, platí 2 roky, pokud se zdravotní stav nezměnil. Do úkolníčku nepiš jména ani zdravotní údaje dětí, stačí odškrtávat počty.',
                ['Připomenout rodičům', 'Zkontrolovat, že jsou posudky od všech dětí', 'Zdravotník vypíše potřebné údaje']),
            $i('Doplnit lékárničku', -14, 'start', 'Rozsah podle přílohy č. 4 vyhlášky č. 106/2001 Sb.'),
            $i('Schůzka vedoucích: poučení všech činných osob', -7, 'start', 'Instruktáž o hygienických požadavcích, prevenci infekčních onemocnění a základech první pomoci.'),
            $i('Připravit zdravotnický deník a seznam účastníků', -3),
            $i('Při příjezdu vybrat prohlášení o bezinfekčnosti', 0, 'start', 'Prohlášení zákonného zástupce nesmí být starší než 1 den. Dítě nesmí být 14 dní před odjezdem v kontaktu s nakaženou osobou.'),
            $i('Vyúčtování tábora', 3, 'end'),
            $i('Vyhodnocení akce: co se povedlo a co příště', 7, 'end', 'Vyplň v okně akce (patička → Akce → tahle akce → Vyhodnocení). Příští rok se ti ukáže při plánování stejné akce.', [], false, true),
            $i('Napsat kroniku a poděkovat pomocníkům', 14, 'end'),
        ]],
        ['name' => 'Víkendovka', 'items' => [
            $i('Domluvit objekt nebo místo a termín', -45),
            $i('Informovat rodiče (termín, cena, co s sebou)', -30),
            $i('Zajistit dopravu a vybrat přihlášky', -21),
            $i('Naplánovat program a rozdělit vedoucí', -14),
            $i('Jídlo: jídelníček a nákup', -10),
            $i('Zdravotník a lékárnička', -7, 'start', '', ['Zajistit zdravotníka', 'Zkontrolovat lékárničku']),
            $i('Potvrdit počet dětí a kontakty na rodiče', -3),
            $i('Vyúčtování víkendovky', 3, 'end'),
            $i('Vyhodnocení akce: co se povedlo a co příště', 7, 'end', 'Vyplň v okně akce (patička → Akce → tahle akce → Vyhodnocení). Příští rok se ti ukáže při plánování stejné akce.', [], false, true),
        ]],
    ];
}

/** Jedna položka balíčku z API; vrací [položka, chyba]. */
function clean_pack_item($raw): array
{
    if (!is_array($raw)) {
        return [null, 'Neplatná položka balíčku.'];
    }
    $title = clean_text($raw['title'] ?? '', 300);
    if ($title === '') {
        return [null, 'Každá položka balíčku potřebuje název.'];
    }
    $days = (int) ($raw['days'] ?? 0);
    if (abs($days) > EVENT_DAYS_LIMIT) {
        return [null, 'Posun smrtolajny je nejvýš ' . EVENT_DAYS_LIMIT . ' dní.'];
    }
    $anchor = (string) ($raw['anchor'] ?? 'start') === 'end' ? 'end' : 'start';
    $subs   = [];
    foreach ((array) ($raw['subs'] ?? []) as $s) {
        $s = trim(preg_replace('/\s+/u', ' ', clean_text(is_array($s) ? ($s['text'] ?? '') : $s, SUBTASK_TEXT_MAX)) ?? '');
        if ($s !== '' && count($subs) < PACK_SUBS_MAX) {
            $subs[] = $s;
        }
    }
    $time = parse_due_time($raw['time'] ?? null);
    if ($time === false) {
        return [null, 'Čas smrtolajny musí být ve tvaru HH:MM (třeba 18:30).'];
    }
    return [[
        'title' => $title, 'description' => clean_text($raw['description'] ?? '', 5000), 'subs' => $subs,
        'days' => $days, 'anchor' => $anchor, 'red_flag' => !empty($raw['red_flag']), 'retro' => !empty($raw['retro']), 'time' => $time,
    ], null];
}

/** Balíček z API; vrací [data, chyba]. */
function clean_pack(array $in): array
{
    $name = clean_text($in['name'] ?? '', 80);
    if ($name === '') {
        return [null, 'Balíček potřebuje název.'];
    }
    $raw = $in['items'] ?? [];
    if (!is_array($raw) || count($raw) > PACK_ITEMS_MAX) {
        return [null, 'V jednom balíčku může být nejvýš ' . PACK_ITEMS_MAX . ' úkolů.'];
    }
    $items = [];
    foreach ($raw as $r) {
        [$it, $err] = clean_pack_item($r);
        if ($err !== null) {
            return [null, $err];
        }
        $items[] = $it;
    }
    return [['name' => $name, 'items' => $items], null];
}

function pack_row(array $r): array
{
    $items = json_decode((string) $r['items'], true);
    return ['id' => (int) $r['id'], 'name' => (string) $r['name'], 'items' => is_array($items) ? $items : []];
}

/** Všechny balíčky; při úplně prvním použití se založí dva výchozí vzory (jen jednou). */
function event_packs_list(): array
{
    $pdo = db();
    if (meta_get('event_packs_seed_v1', '') === '') {
        meta_set('event_packs_seed_v1', '1');
        if ((int) $pdo->query('SELECT COUNT(*) FROM event_packs')->fetchColumn() === 0) {
            $ins = $pdo->prepare('INSERT INTO event_packs (name, items, created_at) VALUES (?, ?, ?)');
            foreach (pack_default_seeds() as $s) {
                $ins->execute([$s['name'], json_encode($s['items'], JSON_UNESCAPED_UNICODE), now_iso()]);
            }
        }
    }
    return array_map('pack_row', $pdo->query('SELECT * FROM event_packs ORDER BY name COLLATE NOCASE, id')->fetchAll());
}

function get_pack(int $id): ?array
{
    $st = db()->prepare('SELECT * FROM event_packs WHERE id = ?');
    $st->execute([$id]);
    $r = $st->fetch();
    return $r ? pack_row($r) : null;
}

/* ------------------------------------------------------------------ */
/*  Akce                                                               */
/* ------------------------------------------------------------------ */

/** Smrtolajna úkolu z akce: začátek nebo konec akce + posun ve dnech (záporný = před). */
function event_task_date(string $from, string $to, string $anchor, int $off): string
{
    $base = new DateTimeImmutable($anchor === 'end' ? $to : $from, tz());
    return $base->modify(($off >= 0 ? '+' : '') . $off . ' days')->format('Y-m-d');
}

/** Klíč pro hledání dřívějších ročníků: název bez čísel, interpunkce a velikosti písmen („Tábor 2027“ a „tábor 2026“ jsou totéž). */
function event_name_key(string $name): string
{
    $k = mb_strtolower($name);
    $k = preg_replace('/[\p{N}\p{P}\p{S}\s]+/u', ' ', $k) ?? $k;
    return trim($k);
}

function event_row(array $r): array
{
    return [
        'id' => (int) $r['id'], 'name' => (string) $r['name'],
        'pack_id' => $r['pack_id'] === null ? null : (int) $r['pack_id'], 'pack_name' => (string) $r['pack_name'],
        'date_from' => (string) $r['date_from'], 'date_to' => (string) $r['date_to'],
        'category_id' => $r['category_id'] === null ? null : (int) $r['category_id'],
        'lead_id' => $r['lead_id'] === null ? null : (int) $r['lead_id'],
        'color' => (string) $r['color'], 'note' => (string) $r['note'],
        'retro_good' => (string) $r['retro_good'], 'retro_next' => (string) $r['retro_next'], 'retro_at' => $r['retro_at'],
    ];
}

/** Akce s počty úkolů (celkem / hotových / po smrtolajně) pro timeline. Nejnovější nahoře není potřeba, řadí se podle začátku. */
function events_list(): array
{
    $pdo   = db();
    $today = (new DateTimeImmutable('today', tz()))->format('Y-m-d');
    $stats = [];
    $st = $pdo->prepare('SELECT event_id, COUNT(*) AS n, SUM(CASE WHEN completed_at IS NOT NULL THEN 1 ELSE 0 END) AS d,
            SUM(CASE WHEN completed_at IS NULL AND due_date IS NOT NULL AND due_date < ? THEN 1 ELSE 0 END) AS late
        FROM tasks WHERE event_id IS NOT NULL AND deleted_at IS NULL GROUP BY event_id');
    $st->execute([$today]);
    foreach ($st->fetchAll() as $r) {
        $stats[(int) $r['event_id']] = ['tasks' => (int) $r['n'], 'done' => (int) $r['d'], 'late' => (int) $r['late']];
    }
    $out = [];
    foreach ($pdo->query('SELECT * FROM events WHERE deleted_at IS NULL ORDER BY date_from, id')->fetchAll() as $r) {
        $e = event_row($r);
        $e += $stats[$e['id']] ?? ['tasks' => 0, 'done' => 0, 'late' => 0];
        $out[] = $e;
    }
    return $out;
}

function get_event(int $id): ?array
{
    $st = db()->prepare('SELECT * FROM events WHERE id = ? AND deleted_at IS NULL');
    $st->execute([$id]);
    $r = $st->fetch();
    return $r ? event_row($r) : null;
}

/** Akce z API (nová i úprava); vrací [data, chyba]. $cur = stávající akce při úpravě. */
function clean_event(array $in, ?array $cur): array
{
    $name = array_key_exists('name', $in) ? clean_text($in['name'], EVENT_NAME_MAX) : ($cur['name'] ?? '');
    if ($name === '') {
        return [null, 'Akce potřebuje název.'];
    }
    $from = array_key_exists('date_from', $in) ? (string) $in['date_from'] : ($cur['date_from'] ?? '');
    if (!valid_date($from)) {
        return [null, 'Akce potřebuje datum začátku.'];
    }
    $to = array_key_exists('date_to', $in) ? (string) $in['date_to'] : ($cur['date_to'] ?? '');
    if ($to === '') {
        $to = $from;
    }
    if (!valid_date($to)) {
        return [null, 'Neplatné datum konce akce.'];
    }
    if ($to < $from) {
        return [null, 'Akce nemůže skončit dřív, než začne.'];
    }
    if ((new DateTimeImmutable($from, tz()))->diff(new DateTimeImmutable($to, tz()))->days > 120) {
        return [null, 'Akce může trvat nejvýš 120 dní.'];
    }
    $cat = array_key_exists('category_id', $in) ? (int) $in['category_id'] : (int) ($cur['category_id'] ?? 0);
    if ($cat > 0 && !($c = get_category($cat))) {
        return [null, 'Kategorie neexistuje.'];
    }
    if ($cat > 0 && (int) ($c['solved'] ?? 0) === 1) {
        return [null, 'Kategorie „' . $c['name'] . '“ je označená jako vyřešená, nová akce do ní nejde přidat.'];
    }
    $lead = array_key_exists('lead_id', $in) ? (int) $in['lead_id'] : (int) ($cur['lead_id'] ?? 0);
    if ($lead > 0 && !get_person($lead)) {
        return [null, 'Člověk neexistuje.'];
    }
    $color = array_key_exists('color', $in) ? (string) $in['color'] : (string) ($cur['color'] ?? '');
    if ($color !== '' && !valid_color($color)) {
        $color = '';
    }
    return [[
        'name' => $name, 'date_from' => $from, 'date_to' => $to, 'category_id' => $cat > 0 ? $cat : null,
        'lead_id' => $lead > 0 ? $lead : null, 'color' => $color,
        'note' => array_key_exists('note', $in) ? clean_text($in['note'], EVENT_NOTE_MAX) : (string) ($cur['note'] ?? ''),
    ], null];
}

/**
 * Vloží úkol (volá se uvnitř transakce). $f: category_id, title, description, assignee_id, helpers[], due_date, red_flag, subs[],
 * event_id, event_off, event_anchor, event_retro. Vrací číslo úkolu.
 */
function insert_task(array $f): int
{
    $pdo = db();
    $now = now_iso();
    $cat = (int) $f['category_id'];
    $pdo->prepare(
        'INSERT INTO tasks (category_id, title, description, assignee_id, due_date, due_time, position, created_at, updated_at, red_flag,
            event_id, event_off, event_anchor, event_retro)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )->execute([$cat, $f['title'], $f['description'] ?? '', $f['assignee_id'] ?? null, $f['due_date'] ?? null,
        !empty($f['due_date']) && ($f['due_time'] ?? '') !== '' ? $f['due_time'] : null, next_task_position($cat), $now, $now,
        !empty($f['red_flag']) ? 1 : 0, $f['event_id'] ?? null, $f['event_off'] ?? null, (string) ($f['event_anchor'] ?? 'start'), !empty($f['event_retro']) ? 1 : 0]);
    $id = (int) $pdo->lastInsertId();
    due_alert_arm($id);
    set_helpers($id, (array) ($f['helpers'] ?? []), $f['assignee_id'] ?? null);
    if (!empty($f['subs'])) {
        add_subtasks($id, (array) $f['subs']);
    }
    return $id;
}

/**
 * Založí akci a (z balíčku) její úkoly. $skip = pořadová čísla položek balíčku, které se nemají založit.
 * Vrací [id akce, [id úkolů], chyba]. Chyba = nic se nezaložilo.
 */
function event_create(array $in, array $skip = []): array
{
    [$ev, $err] = clean_event($in, null);
    if ($err !== null) {
        return [0, [], $err];
    }
    $pack = null;
    if (!empty($in['pack_id'])) {
        $pack = get_pack((int) $in['pack_id']);
        if (!$pack) {
            return [0, [], 'Balíček neexistuje.'];
        }
    }
    $items = [];
    if ($pack) {
        foreach ($pack['items'] as $idx => $it) {
            if (!in_array($idx, $skip, true)) {
                $items[] = $it;
            }
        }
    }
    if ($items && $ev['category_id'] === null) {
        return [0, [], 'Vyber kategorii, do které se úkoly z balíčku založí.'];
    }
    if ($ev['lead_id'] !== null && $items) {
        if ($bad = assign_error([$ev['lead_id']], [], (int) $ev['category_id'])) {
            return [0, [], $bad];
        }
    }
    $pdo = db();
    $pdo->beginTransaction();
    try {
        $pdo->prepare('INSERT INTO events (name, pack_id, pack_name, date_from, date_to, category_id, lead_id, color, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([$ev['name'], $pack ? $pack['id'] : null, $pack ? $pack['name'] : '', $ev['date_from'], $ev['date_to'], $ev['category_id'], $ev['lead_id'], $ev['color'], $ev['note'], now_iso()]);
        $eid = (int) $pdo->lastInsertId();
        $ids = [];
        foreach ($items as $it) {
            $ids[] = insert_task([
                'category_id' => $ev['category_id'], 'title' => $it['title'], 'description' => $it['description'] ?? '',
                'assignee_id' => $ev['lead_id'], 'due_date' => event_task_date($ev['date_from'], $ev['date_to'], (string) $it['anchor'], (int) $it['days']),
                'red_flag' => !empty($it['red_flag']), 'subs' => $it['subs'] ?? [], 'due_time' => $it['time'] ?? null,
                'event_id' => $eid, 'event_off' => (int) $it['days'], 'event_anchor' => (string) $it['anchor'], 'event_retro' => !empty($it['retro']),
            ]);
        }
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
    foreach ($ids as $tid) {
        task_log($tid, 'created', 'úkol založen z balíčku akce ' . log_q($ev['name']));
    }
    return [$eid, $ids, null];
}

/**
 * Změna akce. Změní-li se datum a $reschedule = true, posunou se smrtolajny nehotových úkolů, které se počítají od data akce
 * a které si nikdo ručně nepřepsal. Vrací [počet posunutých úkolů, chyba].
 */
function event_update(int $id, array $in, bool $reschedule): array
{
    $cur = get_event($id);
    if (!$cur) {
        return [0, 'Akce neexistuje.'];
    }
    [$ev, $err] = clean_event($in, $cur);
    if ($err !== null) {
        return [0, $err];
    }
    $pdo = db();
    $moved = 0;
    $pdo->beginTransaction();
    try {
        $pdo->prepare('UPDATE events SET name = ?, date_from = ?, date_to = ?, category_id = ?, lead_id = ?, color = ?, note = ? WHERE id = ?')
            ->execute([$ev['name'], $ev['date_from'], $ev['date_to'], $ev['category_id'], $ev['lead_id'], $ev['color'], $ev['note'], $id]);
        if ($reschedule && ($ev['date_from'] !== $cur['date_from'] || $ev['date_to'] !== $cur['date_to'])) {
            $st = $pdo->prepare('SELECT id, due_date, event_off, event_anchor FROM tasks WHERE event_id = ? AND event_off IS NOT NULL AND completed_at IS NULL AND deleted_at IS NULL');
            $st->execute([$id]);
            $rows = $st->fetchAll();
            $st->closeCursor();
            $upd = $pdo->prepare('UPDATE tasks SET due_date = ?, updated_at = ? WHERE id = ?');
            foreach ($rows as $r) {
                $was = event_task_date($cur['date_from'], $cur['date_to'], (string) $r['event_anchor'], (int) $r['event_off']);
                if ((string) $r['due_date'] !== $was) {
                    continue;   // smrtolajnu si někdo přepsal ručně, tu neměníme
                }
                $new = event_task_date($ev['date_from'], $ev['date_to'], (string) $r['event_anchor'], (int) $r['event_off']);
                if ($new !== $was) {
                    $upd->execute([$new, now_iso(), (int) $r['id']]);
                    due_alert_arm((int) $r['id']);
                    task_log((int) $r['id'], 'due', 'smrtolajna: ' . fmt_date($was) . ' → ' . fmt_date($new) . ' (akce se posunula)');
                    $moved++;
                }
            }
        }
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
    return [$moved, null];
}

/**
 * Smazání akce. $withTasks = i její nehotové úkoly jdou do koše (hotové zůstávají); jinak se úkoly od akce jen odpojí.
 * Vrací počet úkolů, které šly do koše.
 */
function event_delete(int $id, bool $withTasks): int
{
    $pdo = db();
    $n   = 0;
    $pdo->beginTransaction();
    try {
        if ($withTasks) {
            $st = $pdo->prepare('SELECT id FROM tasks WHERE event_id = ? AND completed_at IS NULL AND deleted_at IS NULL');
            $st->execute([$id]);
            $ids = $st->fetchAll(PDO::FETCH_COLUMN);
            $st->closeCursor();
            $now = now_iso();
            foreach ($ids as $tid) {
                $pdo->prepare('UPDATE tasks SET deleted_at = ?, deleted_by_cat = 0, shared = 0, praktikant_shared = 0, updated_at = ? WHERE id = ?')->execute([$now, $now, (int) $tid]);
                $n++;
            }
        }
        $pdo->prepare('UPDATE tasks SET event_id = NULL, event_off = NULL, event_retro = 0 WHERE event_id = ?')->execute([$id]);
        $pdo->prepare('DELETE FROM events WHERE id = ?')->execute([$id]);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
    return $n;
}

/** Slova názvu akce pro porovnání: malá písmena, bez diakritiky, čísel (ročníků) a interpunkce, bez zcela obecných slov. */
function event_name_tokens(string $name): array
{
    $k = mb_strtolower($name);
    $k = preg_replace('/\p{M}+/u', '', $k) ?? $k;   // rozložená diakritika (c + háček)
    $k = strtr($k, ['á' => 'a', 'č' => 'c', 'ď' => 'd', 'é' => 'e', 'ě' => 'e', 'í' => 'i', 'ň' => 'n', 'ó' => 'o', 'ř' => 'r', 'š' => 's',
        'ť' => 't', 'ú' => 'u', 'ů' => 'u', 'ý' => 'y', 'ž' => 'z', 'ä' => 'a', 'ö' => 'o', 'ü' => 'u', 'ß' => 'ss']);
    $k = preg_replace('/[\p{N}\p{P}\p{S}\p{Z}\s]+/u', ' ', $k) ?? $k;
    $all = array_values(array_filter(explode(' ', trim($k)), fn($w) => $w !== ''));
    $stop = ['akce', 'udalost', 'rocnik', 'a', 'i', 'na', 'v', 've', 'se', 'do', 'pro', 's', 'z', 'u', 'k', 'o', 'the'];
    $core = array_values(array_filter($all, fn($w) => !in_array($w, $stop, true)));
    return $core ?: $all;
}

/** Podobnost dvou slov (0 až 1): stejná, zkrácenina nebo jiný tvar (přípona), překlep (jedna až dvě chyby, prohozená písmena). */
function event_token_score(string $a, string $b): float
{
    if ($a === $b) {
        return 1.0;
    }
    [$s, $l] = strlen($a) <= strlen($b) ? [$a, $b] : [$b, $a];
    $ls = mb_strlen($s);
    $ll = mb_strlen($l);
    if ($ls >= 3 && strncmp($l, $s, strlen($s)) === 0 && ($ls >= 5 || $ls / $ll >= 0.5)) {
        return 0.9;   // „podz“ / „podzimní“, „víkend“ / „víkendovka“, „tábor“ / „tábory“
    }
    if ($ll < 5 || strlen($a) > 200 || strlen($b) > 200) {
        return 0.0;   // u krátkých slov by jedna chyba dělala z „ples“ a „les“ totéž
    }
    $cp = 0;   // společný začátek („podzimka“ / „podzimní“): aspoň 5 písmen a většina kratšího slova
    for ($n = min(strlen($a), strlen($b)); $cp < $n && $a[$cp] === $b[$cp]; $cp++) {
    }
    if ($cp >= 5 && $cp / strlen($s) >= 0.7) {
        return 0.8;
    }
    $d   = levenshtein($a, $b);
    $max = $ll >= 9 ? 2 : 1;
    if ($d <= $max) {
        return 0.8;
    }
    if ($d === 2 && strlen($a) === strlen($b)) {   // prohozená sousední písmena („tárob“)
        for ($i = 0, $n = strlen($a) - 1; $i < $n; $i++) {
            if ($a[$i] !== $b[$i]) {
                return substr($a, 0, $i) . $a[$i + 1] . $a[$i] . substr($a, $i + 2) === $b ? 0.8 : 0.0;
            }
        }
    }
    return 0.0;
}

/** Podobnost názvů akcí (0 až 1). Rok, velikost písmen, diakritika, zkratky a překlepy nevadí; slepená nebo rozdělená slova taky ne. */
function event_name_similarity(string $a, string $b): float
{
    $ta = event_name_tokens($a);
    $tb = event_name_tokens($b);
    if (!$ta || !$tb) {
        return 0.0;
    }
    $ja = implode('', $ta);
    $jb = implode('', $tb);
    if ($ja === $jb) {
        return 1.0;
    }
    [$short, $long] = count($ta) <= count($tb) ? [$ta, $tb] : [$tb, $ta];
    $sum  = 0.0;
    $used = [];
    foreach ($short as $w) {
        $best = 0.0;
        $bi   = -1;
        foreach ($long as $i => $v) {
            if (isset($used[$i])) {
                continue;
            }
            $sc = event_token_score($w, $v);
            if ($sc > $best) {
                $best = $sc;
                $bi   = $i;
            }
        }
        if ($bi >= 0) {
            $used[$bi] = true;
            $sum += $best;
        }
    }
    $score = $sum / count($short);
    $m     = min(strlen($ja), strlen($jb));
    if ($m >= 6 && max(strlen($ja), strlen($jb)) <= 200 && levenshtein($ja, $jb) <= max(1, intdiv($m, 8))) {
        $score = max($score, 0.85);
    }
    return $score;
}

const EVENT_SIMILAR_MIN = 0.6;   // od jaké podobnosti názvů se upozorní na dřívější akci

/**
 * Dřívější akce stejného druhu, které mají vyplněné vyhodnocení: stejný balíček, stejný název bez čísel, nebo podobný název
 * (jiný rok, zkrácenina, překlep). Nejdřív jistá shoda, pak podobná, uvnitř nejnovější první. `why` říká, podle čeho se akce vybrala.
 */
function event_prior(string $name, ?int $packId, ?int $excludeId, int $limit = 4): array
{
    $key = event_name_key($name);
    $st  = db()->query("SELECT * FROM events WHERE deleted_at IS NULL AND (retro_good <> '' OR retro_next <> '') ORDER BY date_from DESC, id DESC");
    $sure = [];
    $like = [];
    foreach ($st->fetchAll() as $r) {
        if ($excludeId !== null && (int) $r['id'] === $excludeId) {
            continue;
        }
        $row = event_row($r);
        if ($packId !== null && $r['pack_id'] !== null && (int) $r['pack_id'] === $packId) {
            $sure[] = $row + ['why' => 'pack'];
        } elseif ($key !== '' && event_name_key((string) $r['name']) === $key) {
            $sure[] = $row + ['why' => 'name'];
        } elseif ($name !== '' && event_name_similarity($name, (string) $r['name']) >= EVENT_SIMILAR_MIN) {
            $like[] = $row + ['why' => 'similar'];
        }
    }
    return array_slice(array_merge($sure, $like), 0, $limit);
}

/** Vyhodnocení akce („co se povedlo“, „co příště“). */
function event_retro_save(int $id, string $good, string $next): bool
{
    if (!get_event($id)) {
        return false;
    }
    $good = clean_text($good, EVENT_RETRO_MAX);
    $next = clean_text($next, EVENT_RETRO_MAX);
    db()->prepare('UPDATE events SET retro_good = ?, retro_next = ?, retro_at = ? WHERE id = ?')
        ->execute([$good, $next, ($good !== '' || $next !== '') ? now_iso() : null, $id]);
    return true;
}

/* ------------------------------------------------------------------ */
/*  „Čeká na někoho“                                                   */
/* ------------------------------------------------------------------ */

/** Zkontroluje údaje o čekání. Vrací [na_koho, do_kdy|null, chyba]. */
function clean_waiting($for, $until, ?string $today = null): array
{
    $for = trim(preg_replace('/\s+/u', ' ', clean_text($for, WAITING_MAX)) ?? '');
    if ($until === '' || $until === null) {
        return [$for, null, null];
    }
    if (!valid_date((string) $until)) {
        return [$for, null, 'Neplatné datum připomenutí.'];
    }
    if ($for === '') {
        return ['', null, 'Připomenutí čekání potřebuje vědět, na koho nebo na co se čeká.'];
    }
    $today = $today ?? (new DateTimeImmutable('today', tz()))->format('Y-m-d');
    if ((string) $until < $today) {
        return [$for, null, 'Připomenout se dá dnes nebo později.'];
    }
    return [$for, (string) $until, null];
}

/* ------------------------------------------------------------------ */
/*  Hromadné zadání ze zápisu schůzky                                  */
/* ------------------------------------------------------------------ */

/**
 * Založí víc úkolů najednou. $in: category_id, event_id (nepovinné), items[] = {title, assignee_id, helpers[], due_date, red_flag}.
 * Vrací [[id úkolů], chyba]. Chyba = nic se nezaložilo (řádek, kterého se týká, je v textu).
 */
function bulk_create(array $in): array
{
    $cat = get_category((int) ($in['category_id'] ?? 0));
    if (!$cat) {
        return [[], 'Vyber kategorii, do které se úkoly založí.'];
    }
    if ((int) ($cat['solved'] ?? 0) === 1) {
        return [[], 'Kategorie „' . $cat['name'] . '“ je označená jako vyřešená, nové úkoly do ní nejdou přidat.'];
    }
    $eventId = null;
    if (!empty($in['event_id'])) {
        if (!get_event((int) $in['event_id'])) {
            return [[], 'Akce neexistuje.'];
        }
        $eventId = (int) $in['event_id'];
    }
    $raw = $in['items'] ?? [];
    if (!is_array($raw) || !$raw) {
        return [[], 'Není co založit.'];
    }
    if (count($raw) > BULK_MAX) {
        return [[], 'Najednou jde založit nejvýš ' . BULK_MAX . ' úkolů.'];
    }
    $rows = [];
    foreach (array_values($raw) as $n => $r) {
        $no    = $n + 1;
        $title = clean_text($r['title'] ?? '', 300);
        if ($title === '') {
            return [[], "Řádek $no nemá název."];
        }
        $due = $r['due_date'] ?? null;
        if ($due !== null && $due !== '' && !valid_date((string) $due)) {
            return [[], "Řádek $no: neplatné datum."];
        }
        $a = !empty($r['assignee_id']) && get_person((int) $r['assignee_id']) ? (int) $r['assignee_id'] : null;
        $h = array_values(array_filter(array_map('intval', (array) ($r['helpers'] ?? [])), fn($x) => $x > 0 && $x !== $a && get_person($x)));
        if ($bad = assign_error(array_merge([$a], $h), [], (int) $cat['id'])) {
            return [[], "Řádek $no: $bad"];
        }
        $dtm = parse_due_time($r['due_time'] ?? null);
        if ($dtm === false) {
            return [[], "Řádek $no: čas smrtolajny musí být ve tvaru HH:MM."];
        }
        $rows[] = ['category_id' => (int) $cat['id'], 'title' => $title, 'assignee_id' => $a, 'helpers' => $h, 'due_date' => $due ?: null, 'due_time' => $dtm,
            'red_flag' => !empty($r['red_flag']), 'event_id' => $eventId, 'event_off' => null];
    }
    $pdo = db();
    $pdo->beginTransaction();
    try {
        $ids = [];
        foreach ($rows as $f) {
            $ids[] = insert_task($f);
        }
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
    foreach ($ids as $tid) {
        task_log($tid, 'created', 'úkol založen ze zápisu schůzky');
    }
    return [$ids, null];
}

/* ------------------------------------------------------------------ */
/*  Předání agendy                                                     */
/* ------------------------------------------------------------------ */

/**
 * Předá úkoly jednoho člověka jiným lidem. $moves = [{task_id, to}]. Kdo byl na úkolu hlavním pachatelem, jím přestane být
 * a hlavním se stane příjemce; kdo byl spolupachatelem, přestane jím být a příjemce se stane spolupachatelem.
 * Vrací [['moved' => počet, 'by_target' => [person_id => [úkoly]]], chyba]. Chyba = nic se nepředalo.
 */
function handover_run(int $fromId, array $moves): array
{
    if (!get_person($fromId)) {
        return [null, 'Člověk, kterému se úkoly berou, neexistuje.'];
    }
    if (!$moves) {
        return [null, 'Není co předat.'];
    }
    if (count($moves) > 300) {
        return [null, 'Najednou jde předat nejvýš 300 úkolů.'];
    }
    $plan = [];
    $seen = [];
    foreach ($moves as $m) {
        $tid = (int) ($m['task_id'] ?? 0);
        $to  = (int) ($m['to'] ?? 0);
        if ($tid < 1 || isset($seen[$tid])) {
            continue;
        }
        $seen[$tid] = true;
        $t = get_task($tid);
        if (!$t || $t['completed_at'] !== null) {
            return [null, 'Úkol č. ' . $tid . ' už neexistuje nebo je splněný.'];
        }
        $isMain   = $t['assignee_id'] === $fromId;
        $isHelper = in_array($fromId, $t['helpers'], true);
        if (!$isMain && !$isHelper) {
            return [null, 'Úkol „' . $t['title'] . '“ už nemá ' . person_name_of($fromId) . ' na starosti.'];
        }
        $target = get_person($to);
        if (!$target || $to === $fromId) {
            return [null, 'U úkolu „' . $t['title'] . '“ vyber, komu se předá.'];
        }
        $already = array_values(array_filter(array_merge([$t['assignee_id']], $t['helpers'])));
        if ($bad = assign_error([$to], $already, (int) $t['category_id'])) {
            return [null, 'Úkol „' . $t['title'] . '“: ' . $bad];
        }
        $plan[] = ['task' => $t, 'to' => $to, 'main' => $isMain];
    }
    if (!$plan) {
        return [null, 'Není co předat.'];
    }
    $pdo = db();
    $pdo->beginTransaction();
    try {
        foreach ($plan as $p) {
            $t       = $p['task'];
            $assign  = $t['assignee_id'];
            $helpers = $t['helpers'];
            if ($p['main']) {
                $assign  = $p['to'];
                $helpers = array_values(array_diff($helpers, [$p['to']]));
            } else {
                $helpers = array_values(array_diff($helpers, [$fromId]));
                if ($assign !== $p['to'] && !in_array($p['to'], $helpers, true)) {
                    $helpers[] = $p['to'];
                }
            }
            $pdo->prepare('UPDATE tasks SET assignee_id = ?, updated_at = ? WHERE id = ?')->execute([$assign, now_iso(), (int) $t['id']]);
            set_helpers((int) $t['id'], $helpers, $assign);
        }
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
    $by = [];
    foreach ($plan as $p) {
        $t = $p['task'];
        task_log((int) $t['id'], 'handover', 'předáno: ' . person_name_of($fromId) . ' → ' . person_name_of($p['to']) . ($p['main'] ? ' (hlavní pachatel)' : ' (spolupachatel)'));
        $by[$p['to']][] = ['id' => (int) $t['id'], 'title' => (string) $t['title'], 'main' => $p['main'], 'due' => $t['due_date'], 'cat' => (int) $t['category_id']];
    }
    return [['moved' => count($plan), 'by_target' => $by], null];
}
