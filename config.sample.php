<?php
/**
 * Konfigurace úkolníčku.
 * Zkopíruj tento soubor jako config.php a vyplň hodnoty.
 */
return [
    // Název v záhlaví aplikace
    'app_title' => 'Úkolníček',

    // Heslo pro vstup do aplikace (jedno společné).
    // Můžeš zadat i hash vytvořený pomocí: php -r "echo password_hash('tvoje-heslo', PASSWORD_DEFAULT);"
    'password' => 'zmen-me',

    // Časová zóna (smrtolajny a připomínky se počítají v ní)
    'timezone' => 'Europe/Prague',

    // Veřejná adresa složky s úkolníčkem (bez lomítka na konci).
    // Používá se pro odkazy v Discord zprávách.
    'base_url' => 'https://example.cz/ukolnicek',

    // ---- Discord ---------------------------------------------------------
    // Token bota – kvůli soukromým zprávám (DM) jednotlivým pachatelům.
    'discord_bot_token' => '',

    // Kanál pro souhrnné aktualizace (zadáno / vyřešeno / smrtolajny / oslavy).
    // Stačí JEDNA z těchto dvou možností:
    //  a) webhook kanálu (Nastavení kanálu → Integrace → Webhooky)
    'discord_channel_webhook' => '',
    //  b) ID kanálu (bot musí mít v kanálu právo psát)
    'discord_channel_id' => '',
    // Chceš zprávy do VLÁKNA? Vlákno je v Discordu taky kanál:
    //  – u možnosti b) dej do discord_channel_id ID vlákna (pravý klik na vlákno → Kopírovat ID),
    //  – u možnosti a) dopiš na konec adresy webhooku  ?thread_id=ID_VLÁKNA
    //    (webhook musí být z kanálu, pod kterým vlákno leží).

    // Má se v kanálu @zmiňovat pachatele (pingnout je)?
    'channel_mentions' => true,

    // ---- Připomínky smrtolajn -------------------------------------------
    // Kolik dní předem připomínat (0 = v den smrtolajny).
    'reminder_days' => [3, 1, 0],
    // Od kolika hodin (místního času) se mají připomínky posílat.
    'reminder_hour' => 8,
    // Kolik dní po smrtolajně se ještě denně připomíná zpoždění (0 = vůbec).
    'overdue_max' => 3,
    // Opakovaná připomínka u úkolů, které jsou stále po smrtolajně: po kolika dnech
    // (30, 60, 90… dní po smrtolajně, dokud úkol není hotový). 0 = vypnuto.
    // Přijde soukromá zpráva pachatelům + velké upozornění do kanálu.
    'overdue_repeat_days' => 30,

    // Tajný klíč pro spouštění cron.php přes URL (pro weby bez CLI cronu):
    //   https://example.cz/ukolnicek/cron.php?key=TADY_TEN_KLIC
    // Nech prázdné, pokud cron spouštíš jen z příkazové řádky.
    'cron_key' => '',

    // Adresa, kam úkolník při kliknutí z Discordu (tlačítko „Hotovo“) pošle krátký požadavek na cron.php, aby se zprávy
    // do kanálu odeslaly vedle a odpověď Discordu nezdržely. Funguje jen s vyplněným `cron_key`. Nech prázdné,
    // použije se `base_url`. Vyplň, jen když se úkolník zevnitř serveru dosahuje jinak (třeba 'http://localhost/zmrt').
    'cron_kick_url' => '',

    // Automatická kontrola smrtolajn: spustí se sama po každé změně v úkolníčku
    // a po otevření / přihlášení (stejné jako cron.php, jen na pozadí po odeslání odpovědi).
    // Cron je pak jen pojistka na dny, kdy do úkolníčku nikdo nezajde. false = vypnuto.
    'auto_cron' => true,
    // Nejkratší odstup mezi dvěma automatickými kontrolami v sekundách
    // (častější změny kontrolu nespouštějí znovu; 0 = po každé změně).
    'auto_cron_gap' => 60,

    // Čerstvě založený úkol se vyplňuje postupně (lidé, smrtolajna…), proto se po jeho založení tolik minut neposílají na Discord žádné
    // zprávy o zadání ani o změnách. Pak odejde jedno oznámení „Byl ti přidělen úkol“ / „Zadáno“ s konečnými údaji; změny po téhle době
    // se hlásí jako obvykle. Odeslání obstarává cron (a automatická kontrola po každé změně a přihlášení), takže přijde nejpozději
    // při nejbližším průchodu po uplynutí doby. 0 = oznamovat hned jako dřív.
    'new_task_hold_min' => 30,

    // Kolik dní zůstane člověk přihlášený do úkolníčku od své poslední návštěvy (každá návštěva lhůtu prodlouží znovu).
    // Čím se odhlašuje navíc: přihlášení do Cloudflare Access má vlastní dobu platnosti, viz README, kapitola „Aby tě to neodhlašovalo“.
    'session_days' => 30,

    // Největší fotka přiložená k úkolu v MB (výchozí 8). Prohlížeč fotku před nahráním stejně zmenší na stovky kB; limit hlídá
    // hlavně soubory, které se zmenšit nepodaří. Nahrávání může omezit i PHP na serveru (upload_max_filesize, post_max_size).
    'photo_max_mb' => 8,

    // Úplně při prvním přihlášení se člověka zeptáme „Kdo jsi?“, po odpovědi dostane hlášku a už nikdy víc.
    // false = otázka je vypnutá.
    'first_login_question' => true,

    // Kam se zapisují odpovědi na „Kdo jsi?“ (textový soubor na serveru, stáhneš ho přes FTP). Složka data/ je z webu zavřená.
    // Cesta je relativní k aplikaci, nebo celá. Prázdný řetězec '' = odpovědi se nikam nezapisují
    // (okno pak pod polem napíše, že se odpověď nikam neukládá).
    'first_login_answers_file' => 'data/kdo-jsi.txt',

    // ---- Záloha, měsíční souhrn, kalendář -------------------------------
    // Denní záloha databáze do data/autozaloha-RRRRMMDD.sqlite (jednou za den, hotovo samo). false = vypnuto.
    'backup_daily' => true,
    // Kolik posledních denních záloh se drží (starší se mažou).
    'backup_keep' => 14,

    // Měsíční souhrn do SPOLEČNÉHO kanálu na Discordu (první den nového měsíce od hodiny reminder_hour).
    // Nikdy se neposílá do soukromých zpráv. false = vypnuto.
    'monthly_summary' => true,

    // Společný kalendář red flag se napojuje přímo v aplikaci (patička → Kalendář, jen superadmin),
    // v config.php se nic nenastavuje.

    // ---- Tlačítka „Hotovo“ na Discordu ------------------------------------
    // Pod připomínkami a zprávami o úkolech se objeví tlačítko „Hotovo“ (a po splnění „Znovu otevřít“).
    // Nastavení (jednou):
    //  1. https://discord.com/developers/applications → tvoje aplikace (ta samá, ze které je bot) → General Information.
    //  2. „Interactions Endpoint URL“ = adresa discord.php, např. https://tvoje-adresa/ukolnicek/discord.php → Save.
    //     (Discord adresu hned vyzkouší; discord.php proto musí jít otevřít bez přihlášení: u Cloudflare Access
    //      pro ni zřiď pravidlo Bypass. Pravost každého kliknutí ověřuje podpis od Discordu.)
    //  3. Z téže stránky zkopíruj „Public Key“ a vlož ho sem.
    // Ve společném kanálu tlačítka fungují jen přes bota (discord_bot_token + discord_channel_id), webhook tlačítka neumí.
    // Bez veřejného klíče se tlačítka do zpráv nedávají vůbec.
    'discord_public_key' => '',
    // false = tlačítka vypnutá, i když je klíč vyplněný.
    'discord_buttons' => true,

    // ---- Týdenní přehled „co hoří“ ---------------------------------------
    // Soukromá zpráva na začátku týdne pro každého vedoucího, který si ji zapnul sám (v seznamu lidí, přepínač „týdně“).
    // Den týdne: 1 = pondělí … 7 = neděle. Od které hodiny: výchozí je reminder_hour. false = vypnuto pro všechny.
    'weekly_digest' => true,
    'weekly_digest_day' => 1,
    // 'weekly_digest_hour' => 8,

    // ---- Měsíční záloha jako soubor do společného kanálu na Discordu -----------
    // Jednou měsíčně (první dny měsíce od hodiny reminder_hour) se do společného kanálu pošle záloha databáze jako soubor.
    // Soubor je ZAŠIFROVANÝ heslem níže (obsahuje všechna data úkolníčku, kanál může číst víc lidí než jen vedoucí).
    // Heslo musí mít aspoň 8 znaků; bez něj se záloha neposílá. Ulož si ho jinam (správce hesel): bez něj se záloha nerozbalí.
    // Rozbalení: 7-Zip / WinRAR / Keka (soubor .zip s AES-256), nebo příkaz `openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000`
    // (soubor .enc, když PHP nemá ZipArchive s AES). Bot potřebuje v kanálu právo „Připojovat soubory“.
    'backup_discord' => true,
    'backup_discord_password' => '',
    // Největší povolená velikost souboru v MB (Discord u běžných serverů přijme 10 MB; větší záloha zůstane jen na serveru).
    'backup_discord_max_mb' => 9,
    // true = vždy šifrovat přes openssl (.enc), i když ZIP s AES jde.
    'backup_discord_openssl' => false,

    // ---- Propojení s Google účtem jedním tlačítkem (okno Kalendář → „Propojit s Google účtem“) ----------
    // Každý vedoucí si tak sám propojí svůj Google účet: úkolník mu v něm založí kalendář „Moje smrtolajny (zmrT)“ a plní ho jeho úkoly.
    // Potřebuje jednorázové nastavení v Google Cloud Console (postup je v README, část Kalendář):
    //   Rozhraní API a služby → zapnout Google Calendar API → Obrazovka souhlasu OAuth (Externí; stav publikování „Ve výrobě“)
    //   → Přihlašovací údaje → Vytvořit ID klienta OAuth → Webová aplikace → autorizovaný identifikátor URI pro přesměrování:
    //   https://tvoje-domena.cz/zmrt/google.php  (přesně, jak ho ukáže okno Kalendář u superadmina).
    // Bez obou hodnot tlačítko „Propojit“ není a zůstane jen odběr podle adresy.
    'google_oauth_client_id' => '',
    'google_oauth_client_secret' => '',
    // Adresu pro přesměrování si úkolník odvodí z app_base_url; tady ji lze přepsat (musí se shodovat s tou v Google Cloud Console).
    // 'google_oauth_redirect' => 'https://tvoje-domena.cz/zmrt/google.php',

    // Pro testování – adresy Google API a Discord API (normálně neměnit).
    // 'google_api_base'  => 'https://www.googleapis.com/calendar/v3',
    // 'google_token_url' => 'https://oauth2.googleapis.com/token',
    // 'google_auth_url'  => 'https://accounts.google.com/o/oauth2/v2/auth',
    // 'google_revoke_url' => 'https://oauth2.googleapis.com/revoke',
    'discord_api_base' => 'https://discord.com/api/v10',
];
