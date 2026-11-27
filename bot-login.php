<?php 
require_once __DIR__ . '/browser-request.php';

$config = [
    // 'urlAPI' => 'http://127.0.0.1:8000',
    'urlAPI' => 'https://toolify.id',
    'urlAPINode' => 'http://157.20.32.133:4567',
    'admins' => ['6285932165923', '6287770507775','6287754175829','6285237726787','6287894521051', '62895326976369'],
    'techSupport' => '6287754175829',
];

$loginFailures = [];
$loginCooldownSeconds = 10 * 60;

while(true) {
    $serviceList = makeRequest($config['urlAPI'] . '/api-bot/service-bot-login?api-key=TOOLIFY202912877', null, null, 'GET', 0, 30);
    $serviceListArray = json_decode($serviceList[1], true);
    
    // Check if the response is valid and contains 'data' key
    if (!$serviceListArray || !isset($serviceListArray['data']) || !is_array($serviceListArray['data']) || empty($serviceListArray['data'])) {
        echo "Nothing Login Needed\n";
        sleep(120);
        continue;
    }
    
    $availableServices = array_filter($serviceListArray['data'], function ($service) use ($loginFailures) {
        $serviceId = $service['service_data_id'];
        return ($loginFailures[$serviceId]['cooldown_until'] ?? 0) <= time();
    });
    if (empty($availableServices)) {
        echo "All login services are cooling down\n";
        sleep(30);
        continue;
    }

    $browserRandomId = generateRandomBrowserId('login'); // Generate random ID once per cycle
    
    foreach (array_slice($availableServices, 0, 1, true) as $browserIndex => $service) {
        $serviceName = $service['service_data_name'];
        $serviceId = $service['service_data_id'];
        $serviceNamo = $service['service_name'];
        $reportId = $service['report_id'];
        echo(" - Login {$serviceName} => ");
        
        $status = null;
        $retryCount = 0;
        $parsedUrl = parse_url($service['url']);
        parse_str($parsedUrl['query'] ?? '', $queryParams);
        $proxy = $queryParams['proxy'] ?? null;
        $isChatGPT = stripos($serviceNamo, 'chatgpt') !== false;
        $isNetflix = stripos($serviceNamo, 'netflix') !== false;
        $maxRetry = $isChatGPT ? 3 : 1;
        for ($retry = 1; $retry <= $maxRetry; $retry++) {
            $retryCount = $retry;
            $browserNum = $browserIndex + 1;
            $serviceUrlWithBrowser = withBrowserParams($service['url'], $browserRandomId . '_' . $browserNum);
            $check = makeRequest($serviceUrlWithBrowser, null, null, 'GET');
            $array = json_decode($check[1], true);
            if ($array && isset($array['data']['status'])) {
                $status = $array['data']['status'];
                if ($status == 'success') {
                    break;
                } else if ($status == 'others') {
                    // Missing reset prerequisites require account data to be completed.
                    break;
                } else if ($status == 'cannot_login'){
                    markStatusUpdate($config['urlAPI'], $serviceId, $status);
                    break;
                } else if ($status == 'login'){
                    break;
                } else if ($status == 'banned'){
                    markStatusUpdate($config['urlAPI'], $serviceId, $status);
                    break;
                } else if ($status == 'proxy_error') {
                    // Proxy blocked — retry with new proxy (don't break)
                } else if ($status == 'error') {
                    // Generic error — retry (don't break)
                }
            } else {
                // If response is invalid, treat as error and retry
                $status = 'error';
            }
            if ($retry < $maxRetry) {
                echo "retry {$retry}.. ";
                sleep($isChatGPT ? 10 : 3);
            }
        }

        // Count failed login processes across loop iterations, not individual
        // retries. Infrastructure errors must not change the account status.
        if ($status === 'error' || $status === 'proxy_error' || $status === null) {
            $failures = ($loginFailures[$serviceId]['count'] ?? 0) + 1;
            if ($failures >= 3) {
                $loginFailures[$serviceId] = [
                    'count' => 0,
                    'cooldown_until' => time() + $loginCooldownSeconds,
                ];
                notifyAdmins($config, $serviceName, 'Error [CEK ADMIN]');
                echo "Login error 3x; paused for 10 minutes\n";
            } else {
                $loginFailures[$serviceId] = ['count' => $failures, 'cooldown_until' => 0];
                echo "Login error {$failures}/3\n";
            }
            sleep(5);
            continue;
        }
        unset($loginFailures[$serviceId]);
        
        // Special handling for Netflix: free account or any error becomes cannot_login (except 'free' which stays 'free')
        if ($isNetflix) {
            if (!($status == 'success' || $status == 'login' || $status == 'banned' || $status == 'free')) {
                // Convert any error (proxy_error, error, cannot_login, etc.) to cannot_login
                $status = 'cannot_login';
            }
        }
        
        if ($status == 'success') {
            markReportStatus($config['urlAPI'], $reportId, 'done');
            $successMsg = $proxy ? "Login Success ✅" : "Login Success ✅";
            notifyAdmins($config, $serviceName, $successMsg);
            echo "Login Success \n";
        } else if ($status == 'others') {
            markStatusUpdate($config['urlAPI'], $serviceId, 'others');
            echo "Others: " . checkResponseDetail($array['data']) . "\n";
        } else if ($status == 'cannot_login') {
            markStatusUpdate($config['urlAPI'], $serviceId, $status);
            notifyAdmins($config, $serviceName, "Cannot Login ⚠️");
            echo "Cannot Login \n";
        } else if ($status == 'free') {
            markStatusUpdate($config['urlAPI'], $serviceId, 'not_premium');
            notifyAdmins($config, $serviceName, "Gk Premium 💳");
            echo "Gk Premium \n";
        } else if ($status == 'login') {
            markReportStatus($config['urlAPI'], $reportId, 'done');
            $successMsg = $proxy ? "Login Success ✅" : "Login Success ✅";
            notifyAdmins($config, $serviceName, $successMsg);
            echo "Login Success \n";
        } else if ($status == 'banned') {
            notifyAdmins($config, $serviceName, "Banned ⛔");
            echo "Banned \n";
        } else if ($status == 'proxy_error') {
            notifyAdmins($config, $serviceName, "Proxy Error 🔌");
            echo "Proxy Error \n";
        } else {
            notifyAdmins($config, $serviceName, "Login Gagal 🔄");
            echo "Login Failed ({$status}) \n";
        }
        
    }
}

function generateRandomBrowserId($prefix) {
    $random = bin2hex(random_bytes(4)); // Generate 8-character hex string
    return $prefix . '_' . $random;
}

function markReportStatus($apiUrl, $reportId, $status) {
    makeRequest($apiUrl . '/api-bot/update-report-status/' . $reportId . '/' . $status . '?api-key=TOOLIFY202912877', null, null, 'GET');
}  

function markStatusUpdate($apiUrl, $serviceId, $status) {
    makeRequest($apiUrl.'/api-bot/update-service-status/' . $serviceId . '/' . $status .'?api-key=TOOLIFY202912877', null, null, 'GET');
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

function makeRequest($url, $param = null, $headers = null, $method = 'GET', $followLocation = 0, $timeout = 0) {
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
    
    if ($timeout > 0) {
        curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 10);
        curl_setopt($ch, CURLOPT_TIMEOUT, $timeout);
    }
    
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
    curl_setopt($ch, CURLOPT_HEADER, true);
    curl_setopt($ch, CURLOPT_ENCODING, 'gzip');
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    
    $execute = curl_exec($ch);
    $header_size = curl_getinfo($ch, CURLINFO_HEADER_SIZE);
    $header = $execute === false ? '' : substr($execute, 0, $header_size);
    $body = $execute === false ? '' : substr($execute, $header_size);
    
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
        CURLOPT_TIMEOUT => 30,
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
        CURLOPT_TIMEOUT => 0,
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


?>
