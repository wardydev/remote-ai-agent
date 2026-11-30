<?php 
require_once __DIR__ . '/browser-request.php';

date_default_timezone_set('Asia/Jakarta');

$config = [
    // 'urlAPI' => 'http://127.0.0.1:8000',
    'urlAPI' => 'https://toolify.id',
    'urlAPINode' => 'http://157.20.32.133:4567',
    'admins' => ['6285932165923', '6287770507775','6287754175829','6285237726787','6287894521051', '62895326976369'],
    'techSupport' => '6287754175829',
    'batchSize' => 5, // Multi-curl batch size
    // HTTP watchdogs, not replacements for each JavaScript service's own waits.
    // Allow browser startup/retries and cleanup; override by service or account.
    'defaultCheckTimeout' => 600,
    'serviceTimeouts' => [
        'chatgpt' => 600, 'chatgpt_reset' => 1200, 'canva' => 360,
        'netflix' => 360, 'primevideo' => 240, 'beinsports' => 180,
        'capcut' => 90, 'freepik' => 90, 'deepl' => 90,
        'turnitin' => 900, 'viu' => 900, 'quillbot' => 900,
        'gamma' => 900, 'consensus' => 900, 'deepseek' => 900,
    ],
    'cycleStateFile' => __DIR__ . '/multi-check-cycle.json', // Track cycle per date to survive restart
];

function runMultiCheck($config) {
    while (true) {
        $response = makeRequest($config['urlAPI'] . '/api-bot/service-bot-check?api-key=TOOLIFY202912877', null, null, 'GET', 0, 30);
        $serviceList = json_decode($response[1], true);
        if (!is_array($serviceList) || !isset($serviceList['data']) || !is_array($serviceList['data'])) {
            echo "Unknown Error\n";
            sleep(30);
            continue;
        }
        $total = count($serviceList['data']);
        $cycle = $total ? getNextCycle($config['cycleStateFile']) : null;
        $prefix = generateRandomBrowserId('check');
        $counter = 0;
        foreach (array_chunk($serviceList['data'], $config['batchSize']) as $batch) {
            runMultiCheckBatch($batch, $config, $prefix, $counter, $total, $cycle);
            sleep(1);
        }
        sleep(max(1, (int) ($serviceList['delay_check'] ?? 1800)));
    }
}

function multiCheckServiceTimeout($service, $config) {
    // Account-specific backend configuration takes precedence (seconds).
    $override = filter_var($service['check_timeout_seconds'] ?? null, FILTER_VALIDATE_INT);
    if ($override !== false && $override > 0) return $override;
    $path = parse_url($service['url'] ?? '', PHP_URL_PATH) ?: '';
    preg_match('~/check/([^/]+)/~i', $path, $matches);
    $name = strtolower(rawurldecode($matches[1] ?? ($service['service_name'] ?? '')));
    parse_str(parse_url($service['url'] ?? '', PHP_URL_QUERY) ?: '', $query);
    if ($name === 'chatgpt' && in_array($query['isReset'] ?? '', ['true', '1'], true)) $name = 'chatgpt_reset';
    return max(1, (int) ($config['serviceTimeouts'][$name] ?? $config['defaultCheckTimeout'] ?? 600));
}

function multiCheckUrl($url, $source) {
    // Reuse the batch slots as before; explicit closeBrowser policies still win.
    $fragment = explode('#', $url, 2);
    $parts = explode('?', $fragment[0], 2);
    parse_str($parts[1] ?? '', $query);
    if (!array_key_exists('closeBrowser', $query)) $query['closeBrowser'] = 'false';
    $url = $parts[0] . '?' . http_build_query($query, '', '&', PHP_QUERY_RFC3986)
        . (isset($fragment[1]) ? '#' . $fragment[1] : '');
    return withBrowserParams($url, $source);
}

function classifyMultiCheckResponse($response) {
    $error = $response[3] ?? '';
    $http = $response[2] ?? 0;
    if ($error !== '' || $http !== 200) {
        return ['status' => 'error', 'result' => 'error', 'detail' => $error !== '' ? $error : "HTTP {$http}"];
    }
    $body = json_decode($response[1] ?? '', true);
    if (!is_array($body) || !isset($body['data']) || !is_array($body['data']) || !is_string($body['data']['status'] ?? null)) {
        return ['status' => 'error', 'result' => 'error', 'detail' => 'Invalid check response: missing data.status'];
    }
    $data = $body['data'];
    $status = $data['status'];
    $results = ['premium' => 'premium', 'limit' => 'premium', 'free' => 'not_premium', 'logout' => 'logout', 'banned' => 'banned', 'error' => 'error'];
    if (!isset($results[$status])) return ['status' => 'error', 'result' => 'error', 'detail' => 'Unknown check status'];
    $locked = $status !== 'error' && ($data['pin'] ?? false) === true;
    return ['status' => $status, 'result' => $locked ? 'locked' : $results[$status],
        'pin' => $locked, 'detail' => checkResponseDetail($data)];
}

function runMultiCheckBatch($batch, $config, $prefix, &$counter, $total, $cycle, $reporter = null) {
    $urls = []; $timeouts = []; $responses = [];
    foreach ($batch as $index => $service) {
        try {
            $urls[$index] = multiCheckUrl($service['url'] ?? '', $prefix . '_' . ($index + 1));
            $timeouts[$index] = multiCheckServiceTimeout($service, $config);
        } catch (Throwable $error) {
            unset($urls[$index], $timeouts[$index]);
            $responses[$index] = ['', '', 0, 'Invalid service request configuration'];
        }
    }
    if ($urls) {
        try { $responses += multiCurl($urls, $timeouts); }
        catch (Throwable $error) {
            foreach ($urls as $index => $url) $responses[$index] = ['', '', 0, 'Batch transport failed'];
        }
    }
    $results = [];
    foreach ($batch as $index => $service) {
        $counter++;
        $outcome = classifyMultiCheckResponse($responses[$index] ?? ['', '', 0, 'Missing check response']);
        $results[] = $outcome;
        $name = $service['service_data_name'] ?? 'Unknown service';
        echo " - Checking {$name} ({$counter}/{$total}) => " . ($outcome['status'] === 'error' ? 'Unknown Error' : ucfirst($outcome['status']));
        if ($outcome['status'] === 'limit') echo ': ' . $outcome['detail'];
        if ($outcome['pin'] ?? false) echo ' (Locked)';
        echo "\n";
        // Reporting failures never turn a completed account check into a batch retry.
        runMultiCheckEffect('reporting', function () use ($reporter, $config, $service, $cycle, $outcome) {
            if ($reporter) return $reporter($service, $outcome);
            return reportMultiCheckResult($config, $service, $cycle, $outcome);
        });
    }
    return $results;
}

function runMultiCheckEffect($label, $action) {
    try { return $action(); }
    catch (Throwable $error) {
        echo "Unknown Error\n";
        return false;
    }
}

function reportMultiCheckResult($config, $service, $cycle, $outcome) {
    $id = $service['service_data_id'];
    $name = $service['service_data_name'] ?? 'Unknown service';
    $status = $outcome['status'];
    $updates = ['logout' => 'logout', 'free' => 'not_premium', 'banned' => 'banned'];
    if (isset($updates[$status])) runMultiCheckEffect('status', function () use ($config, $id, $updates, $status) {
        return markStatusUpdate($config['urlAPI'], $id, $updates[$status]);
    });
    $messages = ['logout' => 'Logout 🚫', 'free' => 'Gk Premium 💳', 'banned' => 'Banned ⛔'];
    if (isset($messages[$status])) runMultiCheckEffect('notification', function () use ($config, $name, $messages, $status) {
        return notifyAdmins($config, $name, $messages[$status]);
    });
    if ($status === 'error') runMultiCheckEffect('notification', function () use ($config, $name, $outcome) {
        return notifyTechSupport($config, $name, 'Unknown Error');
    });
    if ($outcome['pin'] ?? false) {
        runMultiCheckEffect('status', function () use ($config, $id) { return markStatusUpdate($config['urlAPI'], $id, 'locked'); });
        runMultiCheckEffect('notification', function () use ($config, $name) { return notifyAdmins($config, $name, 'Locked 🔒'); });
    }
    return runMultiCheckEffect('monitoring', function () use ($config, $id, $cycle, $outcome) {
        return createManagementBot($config, $id, $cycle, $outcome['result']);
    });
}


function getNextCycle($stateFile) {
    $today = date('Y-m-d');
    $cycle = 1;

    if (is_file($stateFile)) {
        $state = json_decode(@file_get_contents($stateFile), true);
        if (is_array($state) && isset($state['date'], $state['cycle']) && $state['date'] === $today) {
            $cycle = intval($state['cycle']) + 1;
        }
    }

    @file_put_contents($stateFile, json_encode([
        'date' => $today,
        'cycle' => $cycle
    ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));

    return $cycle;
}

function createManagementBot($config, $serviceId, $cycle, $result) {
    $url = $config['urlAPI'] . '/api-bot/management-bot/create?api-key=TOOLIFY202912877';
    $body = json_encode([
        'service_data_id' => intval($serviceId),
        'type' => 'check',
        'cycle' => intval($cycle),
        'result' => $result
    ]);

    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $url);
    curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
    curl_setopt($ch, CURLOPT_HTTPHEADER, ['Content-Type: application/json']);
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, 'POST');
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 5);
    curl_setopt($ch, CURLOPT_TIMEOUT, 10);

    $response = curl_exec($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $error = curl_error($ch);
    curl_close($ch);

    if ($response === false || !empty($error) || $httpCode < 200 || $httpCode >= 300) {
        echo "Unknown Error\n";
        return false;
    }

    return true;
}

function markStatusUpdate($apiUrl, $serviceId, $status) {
    return makeRequest($apiUrl.'/api-bot/update-service-status/' . $serviceId . '/' . $status .'?api-key=TOOLIFY202912877', null, null, 'GET');
}

function notifyAdmins($config, $serviceName, $status) {
    $message = "{$serviceName} = {$status}";
    foreach ($config['admins'] as $admin) {
        sendMessage($admin, $message);
    }
}

function notifyTechSupport($config, $serviceName, $status) {
    sendMessage($config['techSupport'], "{$serviceName} = {$status}");
}

function makeRequest($url, $param = null, $headers = null, $method = 'GET', $followLocation = 0, $timeout = 15) {
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $url);
    
    if ($param != null) {
        curl_setopt($ch, CURLOPT_POSTFIELDS, $param);
    }
    
    if ($headers != null) {
        curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    }
    
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
    
    if ($followLocation == 1) {
        curl_setopt($ch, CURLOPT_AUTOREFERER, 1);
        curl_setopt($ch, CURLOPT_FOLLOWLOCATION, 1);
        curl_setopt($ch, CURLOPT_MAXREDIRS, 100);
    }
    
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
    curl_setopt($ch, CURLOPT_HEADER, true);
    curl_setopt($ch, CURLOPT_ENCODING, 'gzip');
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, min(5, $timeout));
    curl_setopt($ch, CURLOPT_TIMEOUT, $timeout);
    
    $execute = curl_exec($ch);
    $header_size = curl_getinfo($ch, CURLINFO_HEADER_SIZE);
    $header = substr((string) $execute, 0, $header_size);
    $body = substr((string) $execute, $header_size);
    
    curl_close($ch);
    return [$header, $body];
}

function sendMessage($to, $message) {
    if (substr($to, 0, 2) === '08') {
        $to = '628' . substr($to, 2);
    }
    
    // Format nomor ke WhatsApp ID format
    $chatId = $to . '@c.us';
    
    $curl = curl_init();
    curl_setopt_array($curl, [
        CURLOPT_URL => 'https://waha.arimadigital.co.id/api/sendText',
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_ENCODING => '',
        CURLOPT_MAXREDIRS => 10,
        CURLOPT_TIMEOUT => 10,
        CURLOPT_CONNECTTIMEOUT => 3,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_HTTP_VERSION => CURL_HTTP_VERSION_1_1,
        CURLOPT_CUSTOMREQUEST => 'POST',
        CURLOPT_SSL_VERIFYPEER => false,
        CURLOPT_HTTPHEADER => [
            'accept: application/json',
            'accept-language: id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
            'content-type: application/json',
            'origin: https://waha.arimadigital.co.id',
            'priority: u=1, i',
            'referer: https://waha.arimadigital.co.id/dashboard/',
            'sec-ch-ua: "Google Chrome";v="149", "Chromium";v="149", "Not)A;Brand";v="24"',
            'sec-ch-ua-mobile: ?0',
            'sec-ch-ua-platform: "macOS"',
            'sec-fetch-dest: empty',
            'sec-fetch-mode: cors',
            'sec-fetch-site: same-origin',
            'user-agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36',
            'x-api-key: waha_api_key_abc123def456'
        ],
        CURLOPT_POSTFIELDS => json_encode([
            'session' => 'notif_bot_toolify',
            'chatId' => $chatId,
            'text' => $message
        ]),
    ]);

    $response = curl_exec($curl);
    $httpCode = curl_getinfo($curl, CURLINFO_HTTP_CODE);
    $error = curl_error($curl);
    curl_close($curl);
    
    // Check for cURL errors
    if ($response === false || !empty($error)) {
        return false;
    }
    
    // Check HTTP status code (accept 200 OK or 201 Created from WAHA API)
    if ($httpCode !== 200 && $httpCode !== 201) {
        return false;
    }
    
    $responseData = json_decode($response, true);
    
    // Return response data or true if successful
    return $responseData !== null ? $responseData : true;
}

// Backup function lama (Wazoid)
function sendMessageWazoid($to, $message) {
    if (substr($to, 0, 2) === '08') {
        $to = '628' . substr($to, 2);
    }
    
    $curl = curl_init();
    curl_setopt_array($curl, [
        CURLOPT_URL => 'https://wazoid.com/api/create-message',
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_ENCODING => '',
        CURLOPT_MAXREDIRS => 10,
        CURLOPT_TIMEOUT => 15,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_HTTP_VERSION => CURL_HTTP_VERSION_1_1,
        CURLOPT_CUSTOMREQUEST => 'POST',
        CURLOPT_POSTFIELDS => [
            'appkey' => '8bf163aa-7347-43a7-9a7f-8b8b03eb2a79',
            'authkey' => 'u03JXu1GkiETAY2tFlRH2YzxV7HdI85y5XnQKCq2sf2LtIzVc5',
            'to' => $to,
            'message' => $message,
            'sandbox' => 'false'
        ],
    ]);

    $response = curl_exec($curl);
    curl_close($curl);
    
    if ($response === false) return false;
    
    $responseData = json_decode($response, true);
    
    if (!is_array($responseData) || !isset($responseData['message_status'])) {
        return false;
    }
    
    return $responseData['message_status'] == 'Success';
}

function generateRandomBrowserId($prefix) {
    $random = bin2hex(random_bytes(4)); // Generate 8-character hex string
    return $prefix . '_' . $random;
}

function multiCurl($urls, $timeouts = 600) {
    $handles = []; $responses = []; $errors = [];
    $multi = curl_multi_init();
    try {
        foreach ($urls as $index => $url) {
            $ch = null;
            try {
                $timeout = is_array($timeouts) ? ($timeouts[$index] ?? 600) : $timeouts;
                $ch = curl_init();
                curl_setopt_array($ch, [
                    CURLOPT_URL => $url, CURLOPT_RETURNTRANSFER => true, CURLOPT_HEADER => true,
                    CURLOPT_ENCODING => 'gzip', CURLOPT_SSL_VERIFYPEER => false,
                    CURLOPT_TIMEOUT => max(1, (int) $timeout), CURLOPT_CONNECTTIMEOUT => min(15, max(1, (int) $timeout)),
                    CURLOPT_CUSTOMREQUEST => 'GET',
                ]);
                $code = curl_multi_add_handle($multi, $ch);
                if ($code !== CURLM_OK) throw new RuntimeException('Cannot add check request');
                $handles[$index] = $ch;
            } catch (Throwable $error) {
                if ($ch) curl_close($ch);
                $responses[$index] = ['', '', 0, 'Cannot initialize check request'];
            }
        }
        do {
            do { $code = curl_multi_exec($multi, $running); } while ($code === CURLM_CALL_MULTI_PERFORM);
            if ($code !== CURLM_OK) throw new RuntimeException('Batch transport failed');
            // Multi-transfer errors are reported here; curl_errno() alone can be 0.
            while ($info = curl_multi_info_read($multi)) {
                foreach ($handles as $index => $handle) {
                    if ($handle === $info['handle']) $errors[$index] = $info['result'];
                }
            }
            if ($running && curl_multi_select($multi, 1.0) === -1) usleep(10000);
        } while ($running);
        foreach ($handles as $index => $ch) {
            $raw = (string) curl_multi_getcontent($ch);
            $headerSize = curl_getinfo($ch, CURLINFO_HEADER_SIZE);
            $errno = $errors[$index] ?? curl_errno($ch);
            // Avoid logging URLs/proxy credentials from cURL's raw error text.
            $detail = $errno === CURLE_OPERATION_TIMEDOUT ? 'Check request timed out' : ($errno ? 'Check transport error (' . $errno . ')' : '');
            $responses[$index] = [substr($raw, 0, $headerSize), substr($raw, $headerSize), curl_getinfo($ch, CURLINFO_HTTP_CODE), $detail];
        }
        return $responses;
    } finally {
        foreach ($handles as $ch) { curl_multi_remove_handle($multi, $ch); curl_close($ch); }
        curl_multi_close($multi);
    }
}

// Including this file for tests/tools does not start the infinite bot loop.
if (realpath($_SERVER['SCRIPT_FILENAME'] ?? '') === __FILE__) runMultiCheck($config);
