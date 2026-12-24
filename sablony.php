<?php
/**
 * Úkolníček – kolo 11: šablony celých kategorií.
 *
 * Šablona kategorie je vzor „kategorie s úkoly“ (třeba Tábor {rok}). Úkoly mají smrtolajny ke konkrétním datům v časovém bloku
 * (den + měsíc, např. 30. 9.), nebo za X dní od založení kategorie, a mohou se samy opakovat po týdnech a měsících.
 * Kategorii lze založit ručně, nebo se zakládá sama každý rok (každých pár měsíců) v den, který si zvolíš.
 * Zprávy na Discord jsou v dcui.php.
 */
require_once __DIR__ . '/lib.php';

const CATTPL_MAX       = 30;
const CATTPL_ITEMS_MAX = 80;
const CATTPL_NAME_MAX  = 80;
const CATTPL_SUBS_MAX  = 30;

/** Jedna položka šablony kategorie z API; vrací [položka, chyba]. $repeatsCategory = šablona zakládá kategorii opakovaně. */
function clean_cattpl_item($raw, bool $repeatsCategory, int $no): array
{
    if (!is_array($raw)) {
        return [null, "Řádek $no: neplatná položka."];
    }
    $title = clean_text($raw['title'] ?? '', 300);
    if ($title === '') {
        return [null, "Řádek $no nemá název úkolu."];
    }
    $subs = [];
    foreach ((array) ($raw['subs'] ?? []) as $s) {
        $s = trim(preg_replace('/\s+/u', ' ', clean_text(is_array($s) ? ($s['text'] ?? '') : $s, SUBTASK_TEXT_MAX)) ?? '');
        if ($s !== '' && count($subs) < CATTPL_SUBS_MAX) {
            $subs[] = $s;
        }
    }
    $md   = '';
    $days = null;
    $rawMd = trim((string) ($raw['md'] ?? ''));
    if ($rawMd !== '') {
        if (!preg_match('/^(\d{1,2})-(\d{1,2})$/', $rawMd, $p) || !checkdate((int) $p[1], (int) $p[2], 2024)) {
            return [null, "Řádek $no: neplatný den nebo měsíc smrtolajny."];
        }
        $md = sprintf('%02d-%02d', (int) $p[1], (int) $p[2]);
    } elseif (isset($raw['days']) && $raw['days'] !== '' && $raw['days'] !== null) {
        $days = (int) $raw['days'];
        if ($days < 0 || $days > 3650) {
            return [null, "Řádek $no: smrtolajna za 0 až 3650 dní od založení."];
        }
    }
    [$every, $unit, $rerr] = clean_recur($raw['recur_every'] ?? 0, $raw['recur_unit'] ?? '');
    if ($rerr !== null) {
        return [null, "Řádek $no: $rerr"];
    }
    if ($every > 0 && $md === '' && $days === null) {
        return [null, "Řádek $no: opakování potřebuje smrtolajnu (datum, nebo počet dní od založení)."];
    }
    if ($every > 0 && $unit === 'year' && $repeatsCategory) {
        return [null, "Řádek $no: úkol se nemůže opakovat každý rok, když se každý rok zakládá celá kategorie znovu. Nech ho bez opakování."];
    }
    $main = (int) ($raw['main_id'] ?? 0);
    $tm   = parse_due_time($raw['time'] ?? null);
    if ($tm === false) {
        return [null, "Řádek $no: čas smrtolajny musí být ve tvaru HH:MM."];
    }
    if ($md === '' && $days === null) {
        $tm = null;   // bez smrtolajny čas nedává smysl
    }
    return [[
        'title' => $title, 'description' => clean_text($raw['description'] ?? '', 5000), 'subs' => $subs,
        'red_flag' => !empty($raw['red_flag']), 'main_id' => $main > 0 && get_person($main) ? $main : null,
        'md' => $md, 'days' => $days, 'recur_every' => $every, 'recur_unit' => $unit, 'time' => $tm,
    ], null];
}

/** Den (a měsíc) zakládání kategorie: 'MM-DD' pro roční, 'DD' pro měsíční opakování. Vrací [řetězec, chyba]. */
function clean_cattpl_repeat_at($raw, string $unit): array
{
    $raw = trim((string) $raw);
    if ($unit === 'year') {
        if (!preg_match('/^(\d{1,2})-(\d{1,2})$/', $raw, $p) || !checkdate((int) $p[1], (int) $p[2], 2024)) {
            return ['', 'Zvol, který den v roce se má nová kategorie zakládat.'];
        }
        return [sprintf('%02d-%02d', (int) $p[1], (int) $p[2]), null];
    }
    if (!ctype_digit($raw) || (int) $raw < 1 || (int) $raw > 31) {
        return ['', 'Zvol, který den v měsíci se má nová kategorie zakládat (1 až 31).'];
    }
    return [(string) (int) $raw, null];
}

/** Šablona kategorie z API; vrací [data, chyba]. */
function clean_cattpl(array $in): array
{
    $name = clean_text($in['name'] ?? '', CATTPL_NAME_MAX);
    if ($name === '') {
        return [null, 'Šablona potřebuje název.'];
    }
    $catName = clean_text($in['cat_name'] ?? '', 80);
    if ($catName === '') {
        return [null, 'Zadej, jak se bude kategorie jmenovat (třeba „Tábor {rok}“).'];
    }
    $color = (string) ($in['color'] ?? '');
    if ($color !== '' && !valid_color($color)) {
        $color = '';
    }
    $unit  = (string) ($in['repeat_unit'] ?? '');
    $every = (int) ($in['repeat_every'] ?? 0);
    $at    = '';
    if ($unit === '' || $every < 1) {
        $unit  = '';
        $every = 0;
    } else {
        if (!in_array($unit, ['month', 'year'], true)) {
            return [null, 'Kategorie se může zakládat po měsících nebo po letech.'];
        }
        if ($every > 60) {
            return [null, 'Kategorie se zakládá nejvýš jednou za 60 ' . ($unit === 'year' ? 'let' : 'měsíců') . '.'];
        }
        [$at, $aerr] = clean_cattpl_repeat_at($in['repeat_at'] ?? '', $unit);
        if ($aerr !== null) {
            return [null, $aerr];
        }
    }
    $raw = $in['items'] ?? [];
    if (!is_array($raw) || count($raw) > CATTPL_ITEMS_MAX) {
        return [null, 'V jedné šabloně může být nejvýš ' . CATTPL_ITEMS_MAX . ' úkolů.'];
    }
    $items = [];
    foreach (array_values($raw) as $n => $r) {
        [$it, $err] = clean_cattpl_item($r, $unit !== '', $n + 1);
        if ($err !== null) {
            return [null, $err];
        }
        $items[] = $it;
    }
    return [['name' => $name, 'cat_name' => $catName, 'color' => $color, 'items' => $items,
        'repeat_every' => $every, 'repeat_unit' => $unit, 'repeat_at' => $at], null];
}

/** Smrtolajna položky při založení kategorie k datu $start: nejbližší výskyt dne a měsíce od $start, nebo $start + dní. */
function cattpl_item_due(array $it, string $start): ?string
{
    if (($it['md'] ?? '') !== '') {
        return fixed_next_date('Y:' . $it['md'], $start);
    }
    if (isset($it['days']) && $it['days'] !== null) {
        return (new DateTimeImmutable($start . ' 00:00:00', tz()))->modify('+' . (int) $it['days'] . ' days')->format('Y-m-d');
    }
    return null;
}

/** Název nové kategorie: {rok} = rok poslední smrtolajny úkolů v kategorii (bez smrtolajen rok založení). */
function cattpl_name_for(array $tpl, string $start, ?string $override = null): string
{
    $name = $override !== null && trim($override) !== '' ? clean_text($override, 80) : (string) $tpl['cat_name'];
    if (strpos($name, '{rok}') === false) {
        return $name;
    }
    $year = (int) substr($start, 0, 4);
    foreach ((array) $tpl['items'] as $it) {
        if ($d = cattpl_item_due($it, $start)) {
            $year = max($year, (int) substr($d, 0, 4));
        }
    }
    return clean_text(str_replace('{rok}', (string) $year, $name), 80);
}

/** Existuje (nesmazaná) kategorie s tímhle názvem? Vrací její id, nebo 0. */
function category_id_by_name(string $name): int
{
    $st = db()->prepare('SELECT id FROM categories WHERE deleted_at IS NULL AND lower(name) = lower(?) LIMIT 1');
    $st->execute([$name]);
    $id = $st->fetchColumn();
    if ($id !== false) {
        return (int) $id;
    }
    // lower() v SQLite nezná velká písmena mimo ASCII, proto ještě porovnání v PHP
    $key = mb_strtolower($name);
    foreach (db()->query('SELECT id, name FROM categories WHERE deleted_at IS NULL')->fetchAll() as $r) {
        if (mb_strtolower((string) $r['name']) === $key) {
            return (int) $r['id'];
        }
    }
    return 0;
}

function cattpl_row(array $r): array
{
    $items = json_decode((string) $r['items'], true);
    $tpl   = [
        'id' => (int) $r['id'], 'name' => (string) $r['name'], 'cat_name' => (string) $r['cat_name'], 'color' => (string) $r['color'],
        'items' => is_array($items) ? $items : [],
        'repeat_every' => (int) $r['repeat_every'], 'repeat_unit' => (string) $r['repeat_unit'], 'repeat_at' => (string) $r['repeat_at'],
        'next_run' => $r['next_run'] !== null && $r['next_run'] !== '' ? (string) $r['next_run'] : null,
        'last_run' => $r['last_run'] !== null && $r['last_run'] !== '' ? (string) $r['last_run'] : null,
        'last_cat_id' => $r['last_cat_id'] === null ? null : (int) $r['last_cat_id'],
    ];
    $today = (new DateTimeImmutable('today', tz()))->format('Y-m-d');
    $tpl['next_name'] = $tpl['next_run'] ? cattpl_name_for($tpl, $tpl['next_run']) : null;
    $tpl['today_name'] = cattpl_name_for($tpl, $today);
    return $tpl;
}

function cattpls_list(): array
{
    return array_map('cattpl_row', db()->query('SELECT * FROM cat_templates ORDER BY name COLLATE NOCASE, id')->fetchAll());
}

function get_cattpl(int $id): ?array
{
    $st = db()->prepare('SELECT * FROM cat_templates WHERE id = ?');
    $st->execute([$id]);
    $r = $st->fetch();
    return $r ? cattpl_row($r) : null;
}

/** Nejbližší den zakládání od $from (včetně): roční 'MM-DD', měsíční 'DD'. */
function cattpl_first_run(string $unit, string $at, string $from): ?string
{
    return fixed_next_date($unit === 'year' ? 'Y:' . $at : 'M:' . $at, $from);
}

/** Další den zakládání po $run (o `every` měsíců / let dál), vždy až po $today. */
function cattpl_next_after(string $run, int $every, string $unit, string $at, string $today): string
{
    $next = $run;
    for ($i = 0; $i < 600; $i++) {
        [$y, $m] = array_map('intval', explode('-', $next));
        if ($unit === 'year') {
            [$mm, $dd] = array_map('intval', explode('-', $at));
            $next = capped_date($y + $every, $mm, $dd);
        } else {
            $tot  = $y * 12 + ($m - 1) + $every;
            $next = capped_date(intdiv($tot, 12), $tot % 12 + 1, (int) $at);
        }
        if ($next > $today) {
            return $next;
        }
    }
    return $next;
}

/**
 * Uloží šablonu (nová: $id = 0). Při zapnutém opakování se (znovu) spočítá den dalšího zakládání, když se změnil plán.
 * Vrací [id, chyba].
 */
function cattpl_save(array $in): array
{
    [$t, $err] = clean_cattpl($in);
    if ($err !== null) {
        return [0, $err];
    }
    $pdo = db();
    $id  = (int) ($in['id'] ?? 0);
    $cur = $id > 0 ? get_cattpl($id) : null;
    if ($id > 0 && !$cur) {
        return [0, 'Šablona neexistuje.'];
    }
    if (!$cur && (int) $pdo->query('SELECT COUNT(*) FROM cat_templates')->fetchColumn() >= CATTPL_MAX) {
        return [0, 'Šablon kategorií může být nejvýš ' . CATTPL_MAX . '. Nepotřebné smaž.'];
    }
    $today = (new DateTimeImmutable('today', tz()))->format('Y-m-d');
    $next  = null;
    if ($t['repeat_unit'] !== '') {
        $same = $cur && $cur['repeat_unit'] === $t['repeat_unit'] && $cur['repeat_every'] === $t['repeat_every'] && $cur['repeat_at'] === $t['repeat_at'];
        $next = $same && $cur['next_run'] ? $cur['next_run'] : cattpl_first_run($t['repeat_unit'], $t['repeat_at'], $today);
    }
    $json = json_encode($t['items'], JSON_UNESCAPED_UNICODE);
    if ($cur) {
        $pdo->prepare('UPDATE cat_templates SET name = ?, cat_name = ?, color = ?, items = ?, repeat_every = ?, repeat_unit = ?, repeat_at = ?, next_run = ? WHERE id = ?')
            ->execute([$t['name'], $t['cat_name'], $t['color'], $json, $t['repeat_every'], $t['repeat_unit'], $t['repeat_at'], $next, $id]);
        return [$id, null];
    }
    $pdo->prepare('INSERT INTO cat_templates (name, cat_name, color, items, repeat_every, repeat_unit, repeat_at, next_run, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        ->execute([$t['name'], $t['cat_name'], $t['color'], $json, $t['repeat_every'], $t['repeat_unit'], $t['repeat_at'], $next, now_iso()]);
    return [(int) $pdo->lastInsertId(), null];
}

/**
 * Založí z šablony kategorii s úkoly. $start = den, od kterého se počítají smrtolajny (dnes, nebo naplánovaný den zakládání).
 * Vrací [id kategorie, [id úkolů], název, chyba]. Chyba = nic se nezaložilo.
 * Osoba, která už se nenabízí nebo je jen pro jinou kategorii, se u úkolu tiše vynechá (zakládání nesmí kvůli tomu selhat).
 */
function cattpl_instantiate(array $tpl, string $start, ?string $nameOverride = null): array
{
    $name = cattpl_name_for($tpl, $start, $nameOverride);
    if ($name === '') {
        return [0, [], '', 'Kategorie potřebuje název.'];
    }
    if ($dup = category_id_by_name($name)) {
        return [0, [], $name, 'Kategorie „' . $name . '“ už existuje. Zvol jiný název, nebo tu stávající přejmenuj či smaž.'];
    }
    $pdo   = db();
    $now   = now_iso();
    $color = valid_color($tpl['color'] ?? '') ? (string) $tpl['color'] : '#377D69';
    $pdo->beginTransaction();
    try {
        $pos = (float) $pdo->query('SELECT COALESCE(MAX(position), 0) + 1 FROM categories')->fetchColumn();
        $pdo->prepare('INSERT INTO categories (name, color, position, project_password, praktikant_mode) VALUES (?, ?, ?, ?, ?)')->execute([$name, $color, $pos, '', 'tasks']);
        $catId = (int) $pdo->lastInsertId();
        $ids   = [];
        foreach ((array) $tpl['items'] as $it) {
            $due = cattpl_item_due($it, $start);
            $a   = !empty($it['main_id']) && get_person((int) $it['main_id']) && assign_error([(int) $it['main_id']], [], $catId) === null ? (int) $it['main_id'] : null;
            $every = (int) ($it['recur_every'] ?? 0);
            $unit  = (string) ($it['recur_unit'] ?? '');
            if ($every < 1 || $due === null || !isset(RECUR_UNITS[$unit])) {
                $every = 0;
                $unit  = '';
            }
            $anchor = null;
            if ($every > 0) {
                $anchor = ($it['md'] ?? '') !== '' ? recur_anchor_for_day($due, $every, $unit, (int) substr((string) $it['md'], 3, 2)) : $due;
            }
            $pdo->prepare('INSERT INTO tasks (category_id, title, description, assignee_id, due_date, due_time, position, created_at, updated_at, red_flag, recur_every, recur_unit, recur_anchor)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
                ->execute([$catId, $it['title'], (string) ($it['description'] ?? ''), $a, $due, $due !== null && ($it['time'] ?? '') !== '' ? $it['time'] : null,
                    next_task_position($catId), $now, $now, !empty($it['red_flag']) ? 1 : 0, $every, $unit, $anchor]);
            $tid = (int) $pdo->lastInsertId();
            due_alert_arm($tid);
            if (!empty($it['subs'])) {
                add_subtasks($tid, array_map(fn($s) => ['text' => $s, 'done' => false], (array) $it['subs']));
            }
            $ids[] = $tid;
        }
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
    foreach ($ids as $tid) {
        task_log($tid, 'created', 'úkol založen ze šablony kategorie ' . log_q((string) $tpl['name']), ['kind' => 'system', 'name' => 'Šablona kategorie']);
    }
    return [$catId, $ids, $name, null];
}

/**
 * Šablony, kterým nadešel den zakládání: založí kategorii a posune plán na další termín. Volá cron (a po změnách úkolníček sám).
 * Kategorie, která už pod stejným jménem existuje, se nezaloží znovu (plán se posune a zapíše se do error logu).
 * Vrací počet založených kategorií.
 */
function cattpl_run_due(?string $today = null): int
{
    $pdo   = db();
    $today = $today ?: (new DateTimeImmutable('today', tz()))->format('Y-m-d');
    $due   = $pdo->prepare("SELECT id, next_run FROM cat_templates WHERE repeat_unit <> '' AND next_run IS NOT NULL AND next_run <= ? ORDER BY next_run, id");
    $due->execute([$today]);
    $made = 0;
    foreach ($due->fetchAll() as $row) {
        $tpl = get_cattpl((int) $row['id']);
        if (!$tpl || $tpl['next_run'] !== (string) $row['next_run']) {
            continue;
        }
        $run  = (string) $tpl['next_run'];
        $next = cattpl_next_after($run, (int) $tpl['repeat_every'], (string) $tpl['repeat_unit'], (string) $tpl['repeat_at'], $today);
        // Plán se posune dřív, než se kategorie založí, a jen jedno kolečko to „vyhraje“ (souběžná kolečka by jinak založila dvě).
        $claim = $pdo->prepare('UPDATE cat_templates SET next_run = ?, last_run = ? WHERE id = ? AND next_run = ?');
        $claim->execute([$next, $run, (int) $tpl['id'], $run]);
        if ($claim->rowCount() !== 1) {
            continue;
        }
        try {
            [$catId, $ids, $name, $err] = cattpl_instantiate($tpl, $run);
            if ($err !== null) {
                error_log('ukolnicek šablona kategorie „' . $tpl['name'] . '“: ' . $err);
                continue;
            }
            $pdo->prepare('UPDATE cat_templates SET last_cat_id = ? WHERE id = ?')->execute([$catId, (int) $tpl['id']]);
            $made++;
            foreach ($ids as $tid) {
                if (($t = get_task($tid)) && $t['assignee_id'] !== null) {
                    cover_reminders($t);
                }
            }
            notify_cattpl_created($tpl, $catId, $name, $ids, true);
        } catch (Throwable $e) {
            error_log('ukolnicek šablona kategorie „' . $tpl['name'] . '“: ' . $e->getMessage());
        }
    }
    return $made;
}

/**
 * Návrh šablony z existující kategorie (ze všech jejích nesmazaných úkolů): smrtolajny se převedou na den a měsíc,
 * rok v názvu se nahradí {rok}. Nic se neukládá, návrh si člověk upraví a uloží sám.
 */
function cattpl_draft_from_category(int $catId): ?array
{
    $cat = get_category($catId);
    if (!$cat) {
        return null;
    }
    $st = db()->prepare('SELECT id FROM tasks WHERE category_id = ? AND deleted_at IS NULL ORDER BY due_date IS NULL, due_date, position, id');
    $st->execute([$catId]);
    $items = [];
    foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $id) {
        if (count($items) >= CATTPL_ITEMS_MAX) {
            break;
        }
        $t = get_task((int) $id);
        if (!$t) {
            continue;
        }
        $every = (int) $t['recur_every'];
        $unit  = (string) $t['recur_unit'];
        $keepR = $every > 0 && in_array($unit, ['week', 'month'], true) && !empty($t['due_date']);
        $items[] = [
            'title' => (string) $t['title'], 'description' => (string) $t['description'],
            'subs' => array_map(fn($s) => $s['text'], get_subtasks((int) $t['id'])),
            'red_flag' => (int) $t['red_flag'] === 1, 'main_id' => $t['assignee_id'],
            'md' => !empty($t['due_date']) ? substr((string) $t['due_date'], 5, 5) : '', 'days' => null,
            'time' => !empty($t['due_date']) && ($t['due_time'] ?? '') !== '' ? (string) $t['due_time'] : null,
            'recur_every' => $keepR ? $every : 0, 'recur_unit' => $keepR ? $unit : '',
        ];
    }
    $catName = (string) $cat['name'];
    $withYear = preg_replace('/(?<!\d)(?:19|20)\d{2}(?!\d)/u', '{rok}', $catName, 1);
    return ['name' => mb_substr($catName, 0, CATTPL_NAME_MAX), 'cat_name' => $withYear ?? $catName, 'color' => (string) $cat['color'], 'items' => $items,
        'repeat_every' => 0, 'repeat_unit' => '', 'repeat_at' => ''];
}
