<?php
declare(strict_types=1);

$privateSessDir = dirname(__DIR__) . '/repositories/AgriShield-GIS/.sessions';
if (!is_dir($privateSessDir)) {
    @mkdir($privateSessDir, 0700, true);
}
if (is_dir($privateSessDir) && is_writable($privateSessDir)) {
    session_save_path($privateSessDir);
}

$isHttps = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
    || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');

session_set_cookie_params([
    'httponly' => true,
    'secure' => $isHttps,
    'samesite' => 'Lax',
]);
session_start();

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

function load_env(): void {
    $candidates = [
        __DIR__ . '/.env',
        dirname(__DIR__) . '/repositories/AgriShield-GIS/.env',
        dirname(__DIR__) . '/.env',
    ];
    foreach ($candidates as $file) {
        if (!is_file($file)) continue;
        $lines = file($file, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
        foreach ($lines as $line) {
            $line = trim($line);
            if ($line === '' || str_starts_with($line, '#')) continue;
            $pos = strpos($line, '=');
            if ($pos === false) continue;
            $key = trim(substr($line, 0, $pos));
            $val = trim(substr($line, $pos + 1));
            if (
                (str_starts_with($val, "'") && str_ends_with($val, "'")) ||
                (str_starts_with($val, '"') && str_ends_with($val, '"'))
            ) {
                $val = substr($val, 1, -1);
            }
            if (getenv($key) === false) {
                putenv("$key=$val");
                $_ENV[$key] = $val;
            }
        }
        break;
    }
}

load_env();

function json_out(int $status, $data): void {
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_SLASHES);
    exit;
}

function read_json(): array {
    $raw = file_get_contents('php://input');
    if (!$raw) return [];
    $decoded = json_decode($raw, true);
    return is_array($decoded) ? $decoded : [];
}

function uuidv4(): string {
    $data = random_bytes(16);
    $data[6] = chr((ord($data[6]) & 0x0f) | 0x40);
    $data[8] = chr((ord($data[8]) & 0x3f) | 0x80);
    return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($data), 4));
}

function now_iso(): string {
    return gmdate('Y-m-d\TH:i:s\Z');
}

function log_audit(PDO $pdo, string $farmId, string $action): void {
    $user = $_SESSION['username'] ?? 'system';
    $pdo->prepare('INSERT INTO audit_logs (id, farm_id, username, action, created_at) VALUES (?, ?, ?, ?, ?)')
        ->execute([uuidv4(), $farmId, $user, substr($action, 0, 255), now_iso()]);
}

function get_pdo(): PDO {
    static $pdo = null;
    if ($pdo !== null) return $pdo;

    $host = getenv('MYSQL_HOST') ?: 'localhost';
    $port = getenv('MYSQL_PORT') ?: '3306';
    $db   = getenv('MYSQL_DATABASE') ?: '';
    $user = getenv('MYSQL_USER') ?: '';
    $pass = getenv('MYSQL_PASSWORD') ?: '';

    try {
        $dsn = "mysql:host=$host;port=$port;dbname=$db;charset=utf8mb4";
        $pdo = new PDO($dsn, $user, $pass, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]);
    } catch (Throwable $e) {
        json_out(500, ['error' => 'Database connection failed: ' . $e->getMessage()]);
    }

    init_schema($pdo);
    return $pdo;
}

function init_schema(PDO $pdo): void {
    static $done = false;
    if ($done) return;
    $done = true;

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS users (
            id VARCHAR(36) PRIMARY KEY,
            username VARCHAR(191) NOT NULL UNIQUE,
            email VARCHAR(191) DEFAULT '',
            password_hash VARCHAR(255) NOT NULL,
            role VARCHAR(32) NOT NULL DEFAULT 'underwriter',
            totp_secret VARCHAR(64) DEFAULT '',
            totp_enabled INT NOT NULL DEFAULT 0,
            preferences_json LONGTEXT,
            created_at VARCHAR(64) NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS farms (
            id VARCHAR(36) PRIMARY KEY,
            work_order_id VARCHAR(64) DEFAULT '',
            name VARCHAR(255) NOT NULL,
            policy_number VARCHAR(128) DEFAULT '',
            farm_type VARCHAR(128) DEFAULT 'Row Crop',
            insured_name VARCHAR(255) DEFAULT '',
            address VARCHAR(255) DEFAULT '',
            center_lat DOUBLE DEFAULT 41.9779,
            center_lng DOUBLE DEFAULT -93.6253,
            zoom INT DEFAULT 16,
            notes LONGTEXT,
            created_by VARCHAR(36) DEFAULT NULL,
            created_at VARCHAR(64) NOT NULL,
            updated_at VARCHAR(64) NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS zones (
            id VARCHAR(36) PRIMARY KEY,
            farm_id VARCHAR(36) NOT NULL,
            name VARCHAR(255) NOT NULL,
            zone_type VARCHAR(128) DEFAULT 'Primary Coverage',
            risk_tier VARCHAR(64) DEFAULT 'Low',
            color VARCHAR(32) DEFAULT '#f59e0b',
            fill_opacity DOUBLE DEFAULT 0.22,
            visible INT DEFAULT 1,
            coverage_limit DOUBLE DEFAULT 0,
            deductible DOUBLE DEFAULT 0,
            notes LONGTEXT,
            geojson LONGTEXT NOT NULL,
            area_sqm DOUBLE DEFAULT 0,
            perimeter_m DOUBLE DEFAULT 0,
            created_at VARCHAR(64) NOT NULL,
            FOREIGN KEY (farm_id) REFERENCES farms(id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS features (
            id VARCHAR(36) PRIMARY KEY,
            farm_id VARCHAR(36) NOT NULL,
            zone_id VARCHAR(36) DEFAULT NULL,
            feature_type VARCHAR(64) NOT NULL,
            name VARCHAR(255) NOT NULL,
            subtype VARCHAR(128) DEFAULT '',
            insured_value DOUBLE DEFAULT 0,
            construction_type VARCHAR(128) DEFAULT '',
            roof_type VARCHAR(128) DEFAULT '',
            year_built VARCHAR(32) DEFAULT '',
            irrigation VARCHAR(128) DEFAULT '',
            capacity VARCHAR(128) DEFAULT '',
            silo_height VARCHAR(64) DEFAULT '',
            metadata_json LONGTEXT,
            notes LONGTEXT,
            color VARCHAR(32) DEFAULT '#3b82f6',
            geojson LONGTEXT NOT NULL,
            area_sqm DOUBLE DEFAULT 0,
            perimeter_m DOUBLE DEFAULT 0,
            created_at VARCHAR(64) NOT NULL,
            FOREIGN KEY (farm_id) REFERENCES farms(id) ON DELETE CASCADE,
            FOREIGN KEY (zone_id) REFERENCES zones(id) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS settings (
            `key` VARCHAR(64) PRIMARY KEY,
            `value` LONGTEXT NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS photos (
            id VARCHAR(36) PRIMARY KEY,
            farm_id VARCHAR(36) NOT NULL,
            feature_id VARCHAR(36) DEFAULT NULL,
            zone_id VARCHAR(36) DEFAULT NULL,
            filename VARCHAR(255) DEFAULT '',
            caption VARCHAR(255) DEFAULT '',
            notes LONGTEXT,
            data_url LONGTEXT NOT NULL,
            created_at VARCHAR(64) NOT NULL,
            FOREIGN KEY (farm_id) REFERENCES farms(id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS snapshots (
            id VARCHAR(36) PRIMARY KEY,
            farm_id VARCHAR(36) NOT NULL,
            label VARCHAR(255) NOT NULL,
            created_by_name VARCHAR(191) DEFAULT '',
            bundle_json LONGTEXT NOT NULL,
            created_at VARCHAR(64) NOT NULL,
            FOREIGN KEY (farm_id) REFERENCES farms(id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS audit_logs (
            id VARCHAR(36) PRIMARY KEY,
            farm_id VARCHAR(36) NOT NULL,
            username VARCHAR(191) DEFAULT '',
            action VARCHAR(255) NOT NULL,
            created_at VARCHAR(64) NOT NULL,
            FOREIGN KEY (farm_id) REFERENCES farms(id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS login_attempts (
            ip VARCHAR(64) PRIMARY KEY,
            attempts INT NOT NULL DEFAULT 0,
            locked_until INT NOT NULL DEFAULT 0
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS farm_shares (
            id VARCHAR(36) PRIMARY KEY,
            farm_id VARCHAR(36) NOT NULL,
            shared_with_user_id VARCHAR(36) NOT NULL,
            permission VARCHAR(16) NOT NULL DEFAULT 'view',
            created_at VARCHAR(64) NOT NULL,
            UNIQUE KEY uniq_farm_user (farm_id, shared_with_user_id),
            FOREIGN KEY (farm_id) REFERENCES farms(id) ON DELETE CASCADE,
            FOREIGN KEY (shared_with_user_id) REFERENCES users(id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");

    foreach (["capacity VARCHAR(128) DEFAULT ''", "silo_height VARCHAR(64) DEFAULT ''", "metadata_json LONGTEXT"] as $colDef) {
        try {
            $pdo->exec("ALTER TABLE features ADD COLUMN $colDef");
        } catch (Throwable $e) {
            // Column already exists
        }
    }
    foreach (["totp_secret VARCHAR(64) DEFAULT ''", "totp_enabled INT NOT NULL DEFAULT 0", "preferences_json LONGTEXT"] as $colDef) {
        try {
            $pdo->exec("ALTER TABLE users ADD COLUMN $colDef");
        } catch (Throwable $e) {
            // Column already exists
        }
    }
    try {
        $pdo->exec("ALTER TABLE farms ADD COLUMN work_order_id VARCHAR(64) DEFAULT ''");
    } catch (Throwable $e) {
        // Column already exists
    }
    try {
        $pdo->exec("ALTER TABLE photos ADD COLUMN notes LONGTEXT");
    } catch (Throwable $e) {
        // Column already exists
    }

    $defaults = [
        'units' => 'both',
        'base_layer' => 'google_sat',
        'native_zoom_cap' => 'auto',
        'mapbox_token' => '',
        'google_key' => '',
        'custom_xyz_url' => '',
    ];
    $stmt = $pdo->prepare('INSERT IGNORE INTO settings (`key`, `value`) VALUES (?, ?)');
    foreach ($defaults as $k => $v) {
        $stmt->execute([$k, $v]);
    }

    $cnt = (int)$pdo->query('SELECT COUNT(*) FROM farms')->fetchColumn();
    if ($cnt === 0) {
        seed_sample_farm($pdo);
    }
}

function seed_sample_farm(PDO $pdo): void {
    $farmId = uuidv4();
    $ts = now_iso();
    $pdo->prepare("
        INSERT INTO farms (id, name, policy_number, farm_type, insured_name, address,
                           center_lat, center_lng, zoom, notes, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ")->execute([
        $farmId,
        'Heartland Heritage Farm (Sample)',
        'AG-2026-04182',
        'Row Crop',
        'Miller Family Farms LLC',
        'Story County, IA',
        42.0205,
        -93.7445,
        16,
        'Sample farm demonstrating buildings, fields, and underwriting zones. Edit or create your own farm anytime.',
        $ts,
        $ts,
    ]);

    $zone1Id = uuidv4();
    $zone1Geo = json_encode([
        'type' => 'Feature',
        'properties' => new stdClass(),
        'geometry' => [
            'type' => 'Polygon',
            'coordinates' => [[
                [-93.7485, 42.0228], [-93.7410, 42.0228],
                [-93.7410, 42.0182], [-93.7485, 42.0182], [-93.7485, 42.0228],
            ]],
        ],
    ]);
    $pdo->prepare("
        INSERT INTO zones (id, farm_id, name, zone_type, risk_tier, color, fill_opacity,
                           visible, coverage_limit, deductible, notes, geojson, area_sqm, perimeter_m, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ")->execute([
        $zone1Id, $farmId, 'Zone A - Primary Farmstead & North Fields',
        'Primary Coverage', 'Low', '#10b981', 0.18, 1, 2500000, 10000,
        'Standard multi-peril crop & farmstead property coverage.', $zone1Geo, 317600.0, 2260.0, $ts,
    ]);
}

function require_login(): void {
    if (empty($_SESSION['user_id'])) {
        json_out(401, ['error' => 'Authentication required']);
    }
}

function require_admin(): void {
    require_login();
    if (($_SESSION['role'] ?? '') !== 'admin') {
        json_out(403, ['error' => 'Admin privileges required']);
    }
}

// --- Pure-PHP TOTP (RFC 6238) Helpers ---
function totp_generate_secret(int $bytes = 20): string {
    $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    $raw = random_bytes($bytes);
    $bits = '';
    for ($i = 0; $i < strlen($raw); $i++) {
        $bits .= str_pad(decbin(ord($raw[$i])), 8, '0', STR_PAD_LEFT);
    }
    $secret = '';
    foreach (str_split($bits, 5) as $chunk) {
        if (strlen($chunk) < 5) $chunk = str_pad($chunk, 5, '0', STR_PAD_RIGHT);
        $secret .= $alphabet[bindec($chunk)];
    }
    return $secret;
}

function base32_decode_str(string $b32): string {
    $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    $b32 = strtoupper(preg_replace('/[^A-Z2-7]/i', '', $b32));
    $bits = '';
    for ($i = 0; $i < strlen($b32); $i++) {
        $idx = strpos($alphabet, $b32[$i]);
        if ($idx === false) continue;
        $bits .= str_pad(decbin($idx), 5, '0', STR_PAD_LEFT);
    }
    $out = '';
    foreach (str_split($bits, 8) as $byte) {
        if (strlen($byte) === 8) $out .= chr(bindec($byte));
    }
    return $out;
}

function totp_code_at(string $secret, int $timeSlice): string {
    $key = base32_decode_str($secret);
    $time = pack('N*', 0) . pack('N*', $timeSlice);
    $hash = hash_hmac('sha1', $time, $key, true);
    $offset = ord(substr($hash, -1)) & 0x0F;
    $part = substr($hash, $offset, 4);
    $val = unpack('N', $part)[1] & 0x7FFFFFFF;
    return str_pad((string)($val % 1000000), 6, '0', STR_PAD_LEFT);
}

function totp_verify(string $secret, string $code, int $window = 1): bool {
    $code = preg_replace('/\s+/', '', $code);
    if (!preg_match('/^\d{6}$/', $code) || $secret === '') return false;
    $slice = (int)floor(time() / 30);
    for ($i = -$window; $i <= $window; $i++) {
        if (hash_equals(totp_code_at($secret, $slice + $i), $code)) {
            return true;
        }
    }
    return false;
}

function totp_uri(string $username, string $secret): string {
    $issuer = rawurlencode('AgriShield GIS');
    $acct = rawurlencode($username);
    return "otpauth://totp/{$issuer}:{$acct}?secret={$secret}&issuer={$issuer}&digits=6&period=30";
}

// --- Per-User Farm Access & Sharing Helpers ---
function generate_work_order_id(PDO $pdo): string {
    $yr = gmdate('Y');
    $cnt = (int)$pdo->query('SELECT COUNT(*) FROM farms')->fetchColumn();
    for ($i = 1; $i <= 9999; $i++) {
        $candidate = sprintf('WO-%s-%04d', $yr, $cnt + $i);
        $chk = $pdo->prepare('SELECT id FROM farms WHERE work_order_id = ?');
        $chk->execute([$candidate]);
        if (!$chk->fetch()) return $candidate;
    }
    return 'WO-' . $yr . '-' . strtoupper(substr(bin2hex(random_bytes(3)), 0, 6));
}

function claim_unowned_farms(PDO $pdo): void {
    $adminId = $pdo->query("SELECT id FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1")->fetchColumn();
    if ($adminId) {
        $pdo->prepare("UPDATE farms SET created_by = ? WHERE created_by IS NULL OR created_by = ''")->execute([$adminId]);
    }
    $missing = $pdo->query("SELECT id FROM farms WHERE work_order_id IS NULL OR work_order_id = ''")->fetchAll();
    foreach ($missing as $m) {
        $wo = generate_work_order_id($pdo);
        $pdo->prepare('UPDATE farms SET work_order_id = ? WHERE id = ?')->execute([$wo, $m['id']]);
    }
}

function get_farm_access(PDO $pdo, string $farmId, string $userId): ?string {
    $stmt = $pdo->prepare('SELECT created_by FROM farms WHERE id = ?');
    $stmt->execute([$farmId]);
    $row = $stmt->fetch();
    if (!$row) return null;
    if ($row['created_by'] === $userId) return 'owner';

    $sStmt = $pdo->prepare('SELECT permission FROM farm_shares WHERE farm_id = ? AND shared_with_user_id = ?');
    $sStmt->execute([$farmId, $userId]);
    $perm = $sStmt->fetchColumn();
    if ($perm === 'edit') return 'edit';
    if ($perm === 'view') return 'view';
    return null;
}

function require_farm_access(PDO $pdo, string $farmId, string $minLevel = 'view'): string {
    $userId = $_SESSION['user_id'] ?? '';
    $role = get_farm_access($pdo, $farmId, $userId);
    if ($role === null) {
        json_out(403, ['error' => 'You do not have access to this farm']);
    }
    $rank = ['view' => 1, 'edit' => 2, 'owner' => 3];
    if (($rank[$role] ?? 0) < ($rank[$minLevel] ?? 1)) {
        json_out(403, ['error' => 'Insufficient permissions for this farm']);
    }
    return $role;
}

function get_farm_bundle(PDO $pdo, string $farmId): ?array {
    $stmt = $pdo->prepare('SELECT * FROM farms WHERE id = ?');
    $stmt->execute([$farmId]);
    $farm = $stmt->fetch();
    if (!$farm) return null;

    $zStmt = $pdo->prepare('SELECT * FROM zones WHERE farm_id = ? ORDER BY created_at ASC');
    $zStmt->execute([$farmId]);
    $zones = $zStmt->fetchAll();
    foreach ($zones as &$z) {
        $z['geojson'] = json_decode($z['geojson'], true);
        $z['visible'] = (bool)$z['visible'];
    }

    $fStmt = $pdo->prepare('SELECT * FROM features WHERE farm_id = ? ORDER BY created_at ASC');
    $fStmt->execute([$farmId]);
    $features = $fStmt->fetchAll();
    foreach ($features as &$f) {
        $f['geojson'] = json_decode($f['geojson'], true);
        $f['metadata'] = !empty($f['metadata_json']) ? (json_decode($f['metadata_json'], true) ?: []) : [];
    }

    $farm['zones'] = $zones;
    $farm['features'] = $features;
    return $farm;
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$route = trim($_GET['route'] ?? '', '/');
$parts = $route === '' ? [] : explode('/', $route);

// GET /api/health
if ($method === 'GET' && $route === 'health') {
    get_pdo();
    json_out(200, ['ok' => true, 'engine' => 'mysql-php']);
}

$pdo = get_pdo();

// Auth routes
if ($method === 'GET' && $route === 'auth/me') {
    $cnt = (int)$pdo->query('SELECT COUNT(*) FROM users')->fetchColumn();
    if (empty($_SESSION['user_id'])) {
        json_out(200, ['authenticated' => false, 'has_users' => $cnt > 0]);
    }
    $uStmt = $pdo->prepare('SELECT id, username, email, role, preferences_json FROM users WHERE id = ?');
    $uStmt->execute([$_SESSION['user_id']]);
    $uRow = $uStmt->fetch();
    $prefs = $uRow && !empty($uRow['preferences_json']) ? (json_decode($uRow['preferences_json'], true) ?: []) : [];
    json_out(200, [
        'authenticated' => true,
        'has_users' => $cnt > 0,
        'user' => [
            'id' => $_SESSION['user_id'],
            'username' => $_SESSION['username'],
            'email' => $uRow['email'] ?? ($_SESSION['email'] ?? ''),
            'role' => $_SESSION['role'] ?? 'underwriter',
            'preferences' => $prefs,
        ],
    ]);
}

if ($route === 'auth/preferences') {
    require_login();
    $uid = $_SESSION['user_id'];
    if ($method === 'GET') {
        $stmt = $pdo->prepare('SELECT email, preferences_json FROM users WHERE id = ?');
        $stmt->execute([$uid]);
        $row = $stmt->fetch();
        $prefs = $row && !empty($row['preferences_json']) ? (json_decode($row['preferences_json'], true) ?: []) : [];
        json_out(200, ['email' => $row['email'] ?? '', 'preferences' => $prefs]);
    }
    if ($method === 'PUT') {
        $data = read_json();
        $email = array_key_exists('email', $data) ? trim((string)$data['email']) : null;
        $prefs = is_array($data['preferences'] ?? null) ? $data['preferences'] : [];
        if ($email !== null) {
            $_SESSION['email'] = $email;
            $pdo->prepare('UPDATE users SET email = ?, preferences_json = ? WHERE id = ?')
                ->execute([$email, json_encode($prefs), $uid]);
        } else {
            $pdo->prepare('UPDATE users SET preferences_json = ? WHERE id = ?')
                ->execute([json_encode($prefs), $uid]);
        }
        json_out(200, ['email' => $_SESSION['email'] ?? '', 'preferences' => $prefs]);
    }
}

if ($method === 'POST' && $route === 'auth/change-password') {
    require_login();
    $uid = $_SESSION['user_id'];
    $data = read_json();
    $curPw = (string)($data['current_password'] ?? '');
    $newPw = (string)($data['new_password'] ?? '');
    if (strlen($newPw) < 6) json_out(400, ['error' => 'New password must be at least 6 characters']);
    $stmt = $pdo->prepare('SELECT password_hash FROM users WHERE id = ?');
    $stmt->execute([$uid]);
    $hash = (string)$stmt->fetchColumn();
    if (!$hash || !password_verify($curPw, $hash)) {
        json_out(401, ['error' => 'Current password is incorrect']);
    }
    $pdo->prepare('UPDATE users SET password_hash = ? WHERE id = ?')->execute([password_hash($newPw, PASSWORD_DEFAULT), $uid]);
    json_out(200, ['ok' => true]);
}

if ($method === 'POST' && $route === 'auth/register') {
    $data = read_json();
    $username = trim((string)($data['username'] ?? ''));
    $password = (string)($data['password'] ?? '');
    $email = trim((string)($data['email'] ?? ''));

    if (strlen($username) < 3 || strlen($password) < 6) {
        json_out(400, ['error' => 'Username (min 3 chars) and password (min 6 chars) are required']);
    }

    $cnt = (int)$pdo->query('SELECT COUNT(*) FROM users')->fetchColumn();
    if ($cnt > 0 && ($_SESSION['role'] ?? '') !== 'admin') {
        json_out(403, ['error' => 'Registration is closed. Ask an administrator to create your account.']);
    }

    $chk = $pdo->prepare('SELECT id FROM users WHERE username = ?');
    $chk->execute([$username]);
    if ($chk->fetch()) {
        json_out(409, ['error' => 'Username already exists']);
    }

    $role = $cnt === 0 ? 'admin' : ($data['role'] ?? 'underwriter');
    if (!in_array($role, ['admin', 'underwriter'], true)) $role = 'underwriter';

    $userId = uuidv4();
    $hash = password_hash($password, PASSWORD_DEFAULT);
    $pdo->prepare('INSERT INTO users (id, username, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        ->execute([$userId, $username, $email, $hash, $role, now_iso()]);

    if ($cnt === 0) {
        $secret = totp_generate_secret();
        $_SESSION['pending_2fa_user_id'] = $userId;
        $_SESSION['pending_2fa_setup'] = true;
        $_SESSION['pending_2fa_secret'] = $secret;
        json_out(201, [
            'requires_2fa' => true,
            'setup_required' => true,
            'secret' => $secret,
            'otpauth_uri' => totp_uri($username, $secret),
        ]);
    }

    json_out(201, ['user' => ['id' => $userId, 'username' => $username, 'email' => $email, 'role' => $role, 'totp_enabled' => false]]);
}

if ($method === 'POST' && $route === 'auth/login') {
    $ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
    $now = time();
    $attStmt = $pdo->prepare('SELECT attempts, locked_until FROM login_attempts WHERE ip = ?');
    $attStmt->execute([$ip]);
    $att = $attStmt->fetch();
    if ($att && (int)$att['locked_until'] > $now) {
        $mins = (int)ceil(((int)$att['locked_until'] - $now) / 60);
        json_out(429, ['error' => "Too many failed login attempts. Try again in {$mins} minute(s)."]);
    }

    $data = read_json();
    $username = trim((string)($data['username'] ?? ''));
    $password = (string)($data['password'] ?? '');

    $stmt = $pdo->prepare('SELECT * FROM users WHERE username = ?');
    $stmt->execute([$username]);
    $user = $stmt->fetch();

    if (!$user || !password_verify($password, $user['password_hash'])) {
        $newAttempts = ($att && (int)$att['locked_until'] <= $now) ? ((int)$att['attempts'] + 1) : 1;
        $lockedUntil = $newAttempts >= 5 ? ($now + 900) : 0; // 15 min lockout after 5 failures
        $pdo->prepare('INSERT INTO login_attempts (ip, attempts, locked_until) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE attempts = VALUES(attempts), locked_until = VALUES(locked_until)')
            ->execute([$ip, $newAttempts, $lockedUntil]);
        json_out(401, ['error' => 'Invalid username or password']);
    }

    // Password valid -> require mandatory TOTP 2FA (setup QR if not yet enabled)
    $_SESSION['pending_2fa_user_id'] = $user['id'];
    if (!empty($user['totp_enabled']) && !empty($user['totp_secret'])) {
        $_SESSION['pending_2fa_setup'] = false;
        unset($_SESSION['pending_2fa_secret']);
        json_out(200, [
            'requires_2fa' => true,
            'setup_required' => false,
        ]);
    } else {
        $secret = totp_generate_secret();
        $_SESSION['pending_2fa_setup'] = true;
        $_SESSION['pending_2fa_secret'] = $secret;
        json_out(200, [
            'requires_2fa' => true,
            'setup_required' => true,
            'secret' => $secret,
            'otpauth_uri' => totp_uri($user['username'], $secret),
        ]);
    }
}

if ($method === 'POST' && $route === 'auth/verify-2fa') {
    $ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
    $now = time();
    $attStmt = $pdo->prepare('SELECT attempts, locked_until FROM login_attempts WHERE ip = ?');
    $attStmt->execute([$ip]);
    $att = $attStmt->fetch();
    if ($att && (int)$att['locked_until'] > $now) {
        $mins = (int)ceil(((int)$att['locked_until'] - $now) / 60);
        json_out(429, ['error' => "Too many failed attempts. Try again in {$mins} minute(s)."]);
    }

    $pendingId = $_SESSION['pending_2fa_user_id'] ?? '';
    if ($pendingId === '') {
        json_out(401, ['error' => 'No pending login session. Please sign in again.']);
    }

    $stmt = $pdo->prepare('SELECT * FROM users WHERE id = ?');
    $stmt->execute([$pendingId]);
    $user = $stmt->fetch();
    if (!$user) {
        json_out(401, ['error' => 'Account not found.']);
    }

    $data = read_json();
    $code = (string)($data['code'] ?? '');
    $isSetup = !empty($_SESSION['pending_2fa_setup']);
    $secret = $isSetup ? (string)($_SESSION['pending_2fa_secret'] ?? '') : (string)($user['totp_secret'] ?? '');

    if (!totp_verify($secret, $code, 1)) {
        $newAttempts = ($att && (int)$att['locked_until'] <= $now) ? ((int)$att['attempts'] + 1) : 1;
        $lockedUntil = $newAttempts >= 5 ? ($now + 900) : 0;
        $pdo->prepare('INSERT INTO login_attempts (ip, attempts, locked_until) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE attempts = VALUES(attempts), locked_until = VALUES(locked_until)')
            ->execute([$ip, $newAttempts, $lockedUntil]);
        json_out(401, ['error' => 'Invalid 6-digit authenticator code']);
    }

    if ($isSetup) {
        $pdo->prepare('UPDATE users SET totp_secret = ?, totp_enabled = 1 WHERE id = ?')
            ->execute([$secret, $user['id']]);
    }

    $pdo->prepare('DELETE FROM login_attempts WHERE ip = ?')->execute([$ip]);
    unset($_SESSION['pending_2fa_user_id'], $_SESSION['pending_2fa_setup'], $_SESSION['pending_2fa_secret']);
    session_regenerate_id(true);
    $_SESSION['user_id'] = $user['id'];
    $_SESSION['username'] = $user['username'];
    $_SESSION['email'] = $user['email'] ?? '';
    $_SESSION['role'] = $user['role'];

    $prefs = !empty($user['preferences_json']) ? (json_decode($user['preferences_json'], true) ?: []) : [];
    json_out(200, ['user' => [
        'id' => $user['id'],
        'username' => $user['username'],
        'email' => $user['email'] ?? '',
        'role' => $user['role'],
        'preferences' => $prefs,
    ]]);
}

if ($method === 'POST' && $route === 'auth/logout') {
    session_destroy();
    json_out(200, ['ok' => true]);
}

// Users (Admin)
if ($method === 'GET' && $route === 'users') {
    require_admin();
    $rows = $pdo->query('SELECT id, username, email, role, totp_enabled, created_at FROM users ORDER BY created_at ASC')->fetchAll();
    foreach ($rows as &$r) $r['totp_enabled'] = (bool)$r['totp_enabled'];
    json_out(200, $rows);
}

if ($method === 'POST' && count($parts) === 3 && $parts[0] === 'users' && $parts[2] === 'reset-2fa') {
    require_admin();
    $pdo->prepare("UPDATE users SET totp_secret = '', totp_enabled = 0 WHERE id = ?")->execute([$parts[1]]);
    json_out(200, ['ok' => true]);
}

if ($method === 'POST' && count($parts) === 3 && $parts[0] === 'users' && $parts[2] === 'reset-password') {
    require_admin();
    $data = read_json();
    $pw = (string)($data['password'] ?? '');
    if (strlen($pw) < 6) json_out(400, ['error' => 'Password must be at least 6 characters']);
    $hash = password_hash($pw, PASSWORD_DEFAULT);
    $pdo->prepare('UPDATE users SET password_hash = ? WHERE id = ?')->execute([$hash, $parts[1]]);
    json_out(200, ['ok' => true]);
}

if ($method === 'DELETE' && count($parts) === 2 && $parts[0] === 'users') {
    require_admin();
    if ($parts[1] === ($_SESSION['user_id'] ?? '')) {
        json_out(400, ['error' => 'Cannot delete your own active account']);
    }
    $pdo->prepare('DELETE FROM users WHERE id = ?')->execute([$parts[1]]);
    json_out(200, ['deleted' => $parts[1]]);
}

// Settings
if ($route === 'settings') {
    require_login();
    if ($method === 'GET') {
        $rows = $pdo->query('SELECT `key`, `value` FROM settings')->fetchAll();
        $out = [];
        foreach ($rows as $r) $out[$r['key']] = $r['value'];
        json_out(200, $out);
    }
    if ($method === 'PUT') {
        $data = read_json();
        $stmt = $pdo->prepare('INSERT INTO settings (`key`, `value`) VALUES (?, ?) ON DUPLICATE KEY UPDATE `value` = VALUES(`value`)');
        foreach ($data as $k => $v) {
            $stmt->execute([$k, (string)$v]);
        }
        $rows = $pdo->query('SELECT `key`, `value` FROM settings')->fetchAll();
        $out = [];
        foreach ($rows as $r) $out[$r['key']] = $r['value'];
        json_out(200, $out);
    }
}

// Share targets (any authenticated user can list usernames to share with)
if ($method === 'GET' && $route === 'users/share-targets') {
    require_login();
    $me = $_SESSION['user_id'] ?? '';
    $stmt = $pdo->prepare('SELECT id, username, role FROM users WHERE id != ? ORDER BY username ASC');
    $stmt->execute([$me]);
    json_out(200, $stmt->fetchAll());
}

// Farms
if ($route === 'farms') {
    require_login();
    claim_unowned_farms($pdo);
    $uid = $_SESSION['user_id'] ?? '';
    if ($method === 'GET') {
        $stmt = $pdo->prepare("
            SELECT f.*,
                   u.username AS owner_username,
                   CASE
                     WHEN f.created_by = ? THEN 'owner'
                     ELSE fs.permission
                   END AS access_role,
                   (SELECT COUNT(*) FROM features WHERE farm_id = f.id AND feature_type = 'building') AS building_count,
                   (SELECT COUNT(*) FROM features WHERE farm_id = f.id AND feature_type = 'field') AS field_count,
                   (SELECT COUNT(*) FROM zones WHERE farm_id = f.id) AS zone_count
            FROM farms f
            LEFT JOIN users u ON u.id = f.created_by
            LEFT JOIN farm_shares fs ON fs.farm_id = f.id AND fs.shared_with_user_id = ?
            WHERE f.created_by = ? OR fs.shared_with_user_id = ?
            ORDER BY f.updated_at DESC
        ");
        $stmt->execute([$uid, $uid, $uid, $uid]);
        json_out(200, $stmt->fetchAll());
    }
    if ($method === 'POST') {
        $data = read_json();
        $farmId = uuidv4();
        $woId = trim((string)($data['work_order_id'] ?? ''));
        if ($woId === '') $woId = generate_work_order_id($pdo);
        $ts = now_iso();
        $pdo->prepare("
            INSERT INTO farms (id, work_order_id, name, policy_number, farm_type, insured_name, address,
                               center_lat, center_lng, zoom, notes, created_by, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ")->execute([
            $farmId,
            $woId,
            $data['name'] ?? 'Untitled Farm',
            $data['policy_number'] ?? '',
            $data['farm_type'] ?? 'Row Crop',
            $data['insured_name'] ?? '',
            $data['address'] ?? '',
            (float)($data['center_lat'] ?? 41.9779),
            (float)($data['center_lng'] ?? -93.6253),
            (int)($data['zoom'] ?? 16),
            $data['notes'] ?? '',
            $uid,
            $ts,
            $ts,
        ]);
        $bundle = get_farm_bundle($pdo, $farmId);
        $bundle['access_role'] = 'owner';
        json_out(201, $bundle);
    }
}

if (count($parts) === 2 && $parts[0] === 'farms') {
    require_login();
    claim_unowned_farms($pdo);
    $farmId = $parts[1];
    if ($method === 'GET') {
        $role = require_farm_access($pdo, $farmId, 'view');
        $bundle = get_farm_bundle($pdo, $farmId);
        if (!$bundle) json_out(404, ['error' => 'Farm not found']);
        $bundle['access_role'] = $role;
        json_out(200, $bundle);
    }
    if ($method === 'PUT') {
        $role = require_farm_access($pdo, $farmId, 'edit');
        $data = read_json();
        $allowed = ['work_order_id', 'name', 'policy_number', 'farm_type', 'insured_name', 'address', 'center_lat', 'center_lng', 'zoom', 'notes'];
        $sets = [];
        $vals = [];
        foreach ($allowed as $k) {
            if (array_key_exists($k, $data)) {
                $sets[] = "`$k` = ?";
                $vals[] = $data[$k];
            }
        }
        if (empty($sets)) json_out(400, ['error' => 'No valid fields']);
        $sets[] = '`updated_at` = ?';
        $vals[] = now_iso();
        $vals[] = $farmId;
        $pdo->prepare('UPDATE farms SET ' . implode(', ', $sets) . ' WHERE id = ?')->execute($vals);
        $bundle = get_farm_bundle($pdo, $farmId);
        $bundle['access_role'] = $role;
        json_out(200, $bundle);
    }
    if ($method === 'DELETE') {
        require_farm_access($pdo, $farmId, 'owner');
        $pdo->prepare('DELETE FROM farms WHERE id = ?')->execute([$farmId]);
        json_out(200, ['deleted' => $farmId]);
    }
}

// Farm Shares: GET/POST /api/farms/<id>/shares, DELETE /api/farms/<id>/shares/<shareId>
if (count($parts) >= 3 && $parts[0] === 'farms' && $parts[2] === 'shares') {
    require_login();
    $farmId = $parts[1];
    require_farm_access($pdo, $farmId, 'owner');

    if (count($parts) === 3 && $method === 'GET') {
        $stmt = $pdo->prepare('SELECT fs.id, fs.farm_id, fs.shared_with_user_id, fs.permission, fs.created_at, u.username FROM farm_shares fs JOIN users u ON u.id = fs.shared_with_user_id WHERE fs.farm_id = ? ORDER BY fs.created_at DESC');
        $stmt->execute([$farmId]);
        json_out(200, $stmt->fetchAll());
    }
    if (count($parts) === 3 && $method === 'POST') {
        $data = read_json();
        $targetUserId = (string)($data['user_id'] ?? '');
        $perm = ($data['permission'] ?? 'view') === 'edit' ? 'edit' : 'view';
        if ($targetUserId === '' || $targetUserId === ($_SESSION['user_id'] ?? '')) {
            json_out(400, ['error' => 'Select another user to share with']);
        }
        $shareId = uuidv4();
        $pdo->prepare('INSERT INTO farm_shares (id, farm_id, shared_with_user_id, permission, created_at) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE permission = VALUES(permission)')
            ->execute([$shareId, $farmId, $targetUserId, $perm, now_iso()]);
        log_audit($pdo, $farmId, "Shared farm ($perm) with user");
        json_out(201, ['ok' => true]);
    }
    if (count($parts) === 4 && $method === 'DELETE') {
        $pdo->prepare('DELETE FROM farm_shares WHERE id = ? AND farm_id = ?')->execute([$parts[3], $farmId]);
        log_audit($pdo, $farmId, 'Revoked farm share');
        json_out(200, ['deleted' => $parts[3]]);
    }
}

// POST /api/farms/<id>/zones
if ($method === 'POST' && count($parts) === 3 && $parts[0] === 'farms' && $parts[2] === 'zones') {
    require_login();
    $farmId = $parts[1];
    require_farm_access($pdo, $farmId, 'edit');
    $data = read_json();
    $zoneId = uuidv4();
    $ts = now_iso();
    $pdo->prepare("
        INSERT INTO zones (id, farm_id, name, zone_type, risk_tier, color, fill_opacity,
                           visible, coverage_limit, deductible, notes, geojson,
                           area_sqm, perimeter_m, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ")->execute([
        $zoneId,
        $farmId,
        $data['name'] ?? 'New Underwriting Zone',
        $data['zone_type'] ?? 'Primary Coverage',
        $data['risk_tier'] ?? 'Low',
        $data['color'] ?? '#f59e0b',
        (float)($data['fill_opacity'] ?? 0.22),
        !empty($data['visible'] ?? true) ? 1 : 0,
        (float)($data['coverage_limit'] ?? 0),
        (float)($data['deductible'] ?? 0),
        $data['notes'] ?? '',
        json_encode($data['geojson']),
        (float)($data['area_sqm'] ?? 0),
        (float)($data['perimeter_m'] ?? 0),
        $ts,
    ]);
    $pdo->prepare('UPDATE farms SET updated_at = ? WHERE id = ?')->execute([$ts, $farmId]);
    $stmt = $pdo->prepare('SELECT * FROM zones WHERE id = ?');
    $stmt->execute([$zoneId]);
    $row = $stmt->fetch();
    $row['geojson'] = json_decode($row['geojson'], true);
    $row['visible'] = (bool)$row['visible'];
    json_out(201, $row);
}

// PUT/DELETE /api/zones/<id>
if (count($parts) === 2 && $parts[0] === 'zones') {
    require_login();
    $zoneId = $parts[1];
    $zCheck = $pdo->prepare('SELECT farm_id FROM zones WHERE id = ?');
    $zCheck->execute([$zoneId]);
    $zFarmId = $zCheck->fetchColumn();
    if (!$zFarmId) json_out(404, ['error' => 'Zone not found']);
    require_farm_access($pdo, $zFarmId, 'edit');
    if ($method === 'PUT') {
        $data = read_json();
        $allowed = ['name', 'zone_type', 'risk_tier', 'color', 'fill_opacity', 'visible', 'coverage_limit', 'deductible', 'notes', 'geojson', 'area_sqm', 'perimeter_m'];
        $sets = [];
        $vals = [];
        foreach ($allowed as $k) {
            if (array_key_exists($k, $data)) {
                $sets[] = "`$k` = ?";
                if ($k === 'geojson') $vals[] = json_encode($data[$k]);
                elseif ($k === 'visible') $vals[] = $data[$k] ? 1 : 0;
                else $vals[] = $data[$k];
            }
        }
        if (empty($sets)) json_out(400, ['error' => 'No valid fields']);
        $vals[] = $zoneId;
        $pdo->prepare('UPDATE zones SET ' . implode(', ', $sets) . ' WHERE id = ?')->execute($vals);
        $stmt = $pdo->prepare('SELECT * FROM zones WHERE id = ?');
        $stmt->execute([$zoneId]);
        $row = $stmt->fetch();
        $pdo->prepare('UPDATE farms SET updated_at = ? WHERE id = ?')->execute([now_iso(), $row['farm_id']]);
        $row['geojson'] = json_decode($row['geojson'], true);
        $row['visible'] = (bool)$row['visible'];
        json_out(200, $row);
    }
    if ($method === 'DELETE') {
        $pdo->prepare('DELETE FROM zones WHERE id = ?')->execute([$zoneId]);
        json_out(200, ['deleted' => $zoneId]);
    }
}

// POST /api/farms/<id>/features
if ($method === 'POST' && count($parts) === 3 && $parts[0] === 'farms' && $parts[2] === 'features') {
    require_login();
    $farmId = $parts[1];
    require_farm_access($pdo, $farmId, 'edit');
    $data = read_json();
    $featId = uuidv4();
    $ts = now_iso();
    $pdo->prepare("
        INSERT INTO features (id, farm_id, zone_id, feature_type, name, subtype,
                              insured_value, construction_type, roof_type, year_built,
                              irrigation, capacity, silo_height, metadata_json, notes, color, geojson, area_sqm, perimeter_m, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ")->execute([
        $featId,
        $farmId,
        !empty($data['zone_id']) ? $data['zone_id'] : null,
        $data['feature_type'] ?? 'building',
        $data['name'] ?? 'Untitled Feature',
        $data['subtype'] ?? '',
        (float)($data['insured_value'] ?? 0),
        $data['construction_type'] ?? '',
        $data['roof_type'] ?? '',
        $data['year_built'] ?? '',
        $data['irrigation'] ?? '',
        $data['capacity'] ?? '',
        $data['silo_height'] ?? '',
        json_encode($data['metadata'] ?? new stdClass()),
        $data['notes'] ?? '',
        $data['color'] ?? '#3b82f6',
        json_encode($data['geojson']),
        (float)($data['area_sqm'] ?? 0),
        (float)($data['perimeter_m'] ?? 0),
        $ts,
    ]);
    $pdo->prepare('UPDATE farms SET updated_at = ? WHERE id = ?')->execute([$ts, $farmId]);
    $stmt = $pdo->prepare('SELECT * FROM features WHERE id = ?');
    $stmt->execute([$featId]);
    $row = $stmt->fetch();
    $row['geojson'] = json_decode($row['geojson'], true);
    $row['metadata'] = !empty($row['metadata_json']) ? (json_decode($row['metadata_json'], true) ?: []) : [];
    json_out(201, $row);
}

// PUT/DELETE /api/features/<id>
if (count($parts) === 2 && $parts[0] === 'features') {
    require_login();
    $featId = $parts[1];
    $fCheck = $pdo->prepare('SELECT farm_id FROM features WHERE id = ?');
    $fCheck->execute([$featId]);
    $fFarmId = $fCheck->fetchColumn();
    if (!$fFarmId) json_out(404, ['error' => 'Feature not found']);
    require_farm_access($pdo, $fFarmId, 'edit');
    if ($method === 'PUT') {
        $data = read_json();
        $allowed = ['zone_id', 'feature_type', 'name', 'subtype', 'insured_value', 'construction_type', 'roof_type', 'year_built', 'irrigation', 'capacity', 'silo_height', 'metadata', 'notes', 'color', 'geojson', 'area_sqm', 'perimeter_m'];
        $sets = [];
        $vals = [];
        foreach ($allowed as $k) {
            if (array_key_exists($k, $data)) {
                if ($k === 'metadata') {
                    $sets[] = '`metadata_json` = ?';
                    $vals[] = json_encode($data[$k] ?: new stdClass());
                } else {
                    $sets[] = "`$k` = ?";
                    if ($k === 'geojson') $vals[] = json_encode($data[$k]);
                    elseif ($k === 'zone_id' && empty($data[$k])) $vals[] = null;
                    else $vals[] = $data[$k];
                }
            }
        }
        if (empty($sets)) json_out(400, ['error' => 'No valid fields']);
        $vals[] = $featId;
        $pdo->prepare('UPDATE features SET ' . implode(', ', $sets) . ' WHERE id = ?')->execute($vals);
        $stmt = $pdo->prepare('SELECT * FROM features WHERE id = ?');
        $stmt->execute([$featId]);
        $row = $stmt->fetch();
        $pdo->prepare('UPDATE farms SET updated_at = ? WHERE id = ?')->execute([now_iso(), $row['farm_id']]);
        $row['geojson'] = json_decode($row['geojson'], true);
        $row['metadata'] = !empty($row['metadata_json']) ? (json_decode($row['metadata_json'], true) ?: []) : [];
        json_out(200, $row);
    }
    if ($method === 'DELETE') {
        $stmt = $pdo->prepare('SELECT farm_id, name, feature_type FROM features WHERE id = ?');
        $stmt->execute([$featId]);
        $row = $stmt->fetch();
        $pdo->prepare('DELETE FROM features WHERE id = ?')->execute([$featId]);
        if ($row) {
            log_audit($pdo, $row['farm_id'], 'Deleted ' . $row['feature_type'] . ': ' . $row['name']);
        }
        json_out(200, ['deleted' => $featId]);
    }
}

// Photos: GET/POST /api/farms/<id>/photos
if (count($parts) === 3 && $parts[0] === 'farms' && $parts[2] === 'photos') {
    require_login();
    $farmId = $parts[1];
    if ($method === 'GET') {
        require_farm_access($pdo, $farmId, 'view');
        $featureId = $_GET['feature_id'] ?? '';
        $zoneId = $_GET['zone_id'] ?? '';
        if ($featureId !== '') {
            $stmt = $pdo->prepare('SELECT * FROM photos WHERE farm_id = ? AND feature_id = ? ORDER BY created_at DESC');
            $stmt->execute([$farmId, $featureId]);
        } elseif ($zoneId !== '') {
            $stmt = $pdo->prepare('SELECT * FROM photos WHERE farm_id = ? AND zone_id = ? ORDER BY created_at DESC');
            $stmt->execute([$farmId, $zoneId]);
        } else {
            $stmt = $pdo->prepare('SELECT * FROM photos WHERE farm_id = ? ORDER BY created_at DESC');
            $stmt->execute([$farmId]);
        }
        json_out(200, $stmt->fetchAll());
    }
    if ($method === 'POST') {
        require_farm_access($pdo, $farmId, 'edit');
        $data = read_json();
        if (empty($data['data_url'])) json_out(400, ['error' => 'Missing image data']);
        $photoId = uuidv4();
        $ts = now_iso();
        $pdo->prepare('INSERT INTO photos (id, farm_id, feature_id, zone_id, filename, caption, data_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([
                $photoId,
                $farmId,
                !empty($data['feature_id']) ? $data['feature_id'] : null,
                !empty($data['zone_id']) ? $data['zone_id'] : null,
                $data['filename'] ?? 'photo.jpg',
                $data['caption'] ?? '',
                $data['data_url'],
                $ts,
            ]);
        log_audit($pdo, $farmId, 'Uploaded photo: ' . ($data['caption'] ?: ($data['filename'] ?? 'photo')));
        $stmt = $pdo->prepare('SELECT * FROM photos WHERE id = ?');
        $stmt->execute([$photoId]);
        json_out(201, $stmt->fetch());
    }
}

// PUT/DELETE /api/photos/<id>
if (count($parts) === 2 && $parts[0] === 'photos') {
    require_login();
    $pCheck = $pdo->prepare('SELECT farm_id, filename, caption FROM photos WHERE id = ?');
    $pCheck->execute([$parts[1]]);
    $pRow = $pCheck->fetch();
    if (!$pRow) json_out(404, ['error' => 'Photo not found']);

    if ($method === 'PUT') {
        require_farm_access($pdo, $pRow['farm_id'], 'edit');
        $data = read_json();
        $caption = array_key_exists('caption', $data) ? (string)$data['caption'] : ($pRow['caption'] ?? '');
        $notes = array_key_exists('notes', $data) ? (string)$data['notes'] : '';
        $pdo->prepare('UPDATE photos SET caption = ?, notes = ? WHERE id = ?')->execute([$caption, $notes, $parts[1]]);
        log_audit($pdo, $pRow['farm_id'], 'Updated photo notes: ' . ($caption ?: $pRow['filename']));
        $stmt = $pdo->prepare('SELECT * FROM photos WHERE id = ?');
        $stmt->execute([$parts[1]]);
        json_out(200, $stmt->fetch());
    }
    if ($method === 'DELETE') {
        require_farm_access($pdo, $pRow['farm_id'], 'edit');
        $pdo->prepare('DELETE FROM photos WHERE id = ?')->execute([$parts[1]]);
        json_out(200, ['deleted' => $parts[1]]);
    }
}

// Snapshots: GET/POST /api/farms/<id>/snapshots
if (count($parts) === 3 && $parts[0] === 'farms' && $parts[2] === 'snapshots') {
    require_login();
    $farmId = $parts[1];
    if ($method === 'GET') {
        require_farm_access($pdo, $farmId, 'view');
        $stmt = $pdo->prepare('SELECT id, farm_id, label, created_by_name, bundle_json, created_at FROM snapshots WHERE farm_id = ? ORDER BY created_at DESC');
        $stmt->execute([$farmId]);
        $rows = $stmt->fetchAll();
        foreach ($rows as &$r) {
            $r['bundle'] = json_decode($r['bundle_json'], true);
            unset($r['bundle_json']);
        }
        json_out(200, $rows);
    }
    if ($method === 'POST') {
        require_farm_access($pdo, $farmId, 'edit');
        $data = read_json();
        $label = trim((string)($data['label'] ?? ''));
        if ($label === '') $label = 'Snapshot ' . substr(now_iso(), 0, 10);
        $bundle = get_farm_bundle($pdo, $farmId);
        if (!$bundle) json_out(404, ['error' => 'Farm not found']);
        $snapId = uuidv4();
        $ts = now_iso();
        $user = $_SESSION['username'] ?? '';
        $pdo->prepare('INSERT INTO snapshots (id, farm_id, label, created_by_name, bundle_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            ->execute([$snapId, $farmId, $label, $user, json_encode($bundle), $ts]);
        log_audit($pdo, $farmId, "Saved policy snapshot: $label");
        json_out(201, ['id' => $snapId, 'farm_id' => $farmId, 'label' => $label, 'created_by_name' => $user, 'bundle' => $bundle, 'created_at' => $ts]);
    }
}

// DELETE /api/snapshots/<id>
if ($method === 'DELETE' && count($parts) === 2 && $parts[0] === 'snapshots') {
    require_login();
    $sCheck = $pdo->prepare('SELECT farm_id FROM snapshots WHERE id = ?');
    $sCheck->execute([$parts[1]]);
    $sFarmId = $sCheck->fetchColumn();
    if (!$sFarmId) json_out(404, ['error' => 'Snapshot not found']);
    require_farm_access($pdo, $sFarmId, 'edit');
    $pdo->prepare('DELETE FROM snapshots WHERE id = ?')->execute([$parts[1]]);
    json_out(200, ['deleted' => $parts[1]]);
}

// Audit: GET /api/farms/<id>/audit
if ($method === 'GET' && count($parts) === 3 && $parts[0] === 'farms' && $parts[2] === 'audit') {
    require_login();
    require_farm_access($pdo, $parts[1], 'view');
    $stmt = $pdo->prepare('SELECT * FROM audit_logs WHERE farm_id = ? ORDER BY created_at DESC LIMIT 100');
    $stmt->execute([$parts[1]]);
    json_out(200, $stmt->fetchAll());
}

json_out(404, ['error' => 'Endpoint not found']);
