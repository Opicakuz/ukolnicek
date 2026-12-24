<?php
/**
 * Úkolníček – manifest webové aplikace (instalace na telefon nebo počítač).
 * Prohlížeč si ho vyžádá přes <link rel="manifest" href="manifest.php">, které do stránky vloží assets/pwa.js
 * (nebo ho můžeš vložit do index.php sám, viz README). Název se bere z config.php (app_title).
 */
require_once __DIR__ . '/lib.php';

$title = trim((string) cfg('app_title', 'zmrT: záznamník mučivých restů Titia'));
if ($title === '') {
    $title = 'Úkolníček';
}
$short = mb_strpos($title, ':') !== false ? trim(mb_substr($title, 0, mb_strpos($title, ':'))) : mb_substr($title, 0, 12);

header('Content-Type: application/manifest+json; charset=utf-8');
header('Cache-Control: no-cache');
echo json_encode([
    'id'               => './',
    'name'             => $title,
    'short_name'       => $short !== '' ? $short : 'Úkolníček',
    'description'      => 'Úkolníček oddílu Titio: úkoly, smrtolajny a komentáře.',
    'lang'             => 'cs',
    'dir'              => 'ltr',
    'start_url'        => './',
    'scope'            => './',
    'display'          => 'standalone',
    'orientation'      => 'any',
    'background_color' => '#EEF8F4',
    'theme_color'      => '#377D69',
    'categories'       => ['productivity'],
    'icons'            => [
        ['src' => 'assets/pwa/icon-192.png', 'sizes' => '192x192', 'type' => 'image/png', 'purpose' => 'any'],
        ['src' => 'assets/pwa/icon-512.png', 'sizes' => '512x512', 'type' => 'image/png', 'purpose' => 'any'],
        ['src' => 'assets/pwa/icon-maskable-512.png', 'sizes' => '512x512', 'type' => 'image/png', 'purpose' => 'maskable'],
    ],
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
