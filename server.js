const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
const port = process.env.PORT || 8090;

const FLUTTER_SDK = '/opt/flutter';
const FRONTEND_SERVER = path.join(FLUTTER_SDK, 'bin/cache/artifacts/engine/linux-x64/frontend_server.dart.snapshot');
const PATCHED_SDK = path.join(FLUTTER_SDK, 'bin/cache/artifacts/engine/common/flutter_patched_sdk/');

let frontendServerProcess = null;
let currentWsClient = null;

// واجهة المعاينة الحية تفتح مباشرة عند طلب الرابط الثابت
app.get('/', (req, res) => {
    res.send(`
        <!DOCTYPE html>
        <html lang="ar">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>SDK Flutter Live Preview Canvas</title>
            <style>
                body { margin: 0; padding: 0; background: #0f0f12; font-family: monospace; color: #00ffcc; display: flex; flex-direction: column; height: 100vh; justify-content: center; align-items: center; }
                .device-container { width: 360px; height: 640px; border: 12px solid #252529; border-radius: 32px; background: #fff; box-shadow: 0 20px 50px rgba(0,0,0,0.8); overflow: hidden; position: relative; }
                .status-bar { padding: 10px; background: #1a1a1f; text-align: center; font-size: 12px; width: 100%; box-sizing: border-box; }
                #canvas-placeholder { padding: 40px; text-align: center; color: #555; font-size: 16px; }
            </style>
        </head>
        <body>
            <div class="status-bar" id="status">🔄 جاري فحص استجابة الـ SDK والنهوض التلقائي...</div>
            <div class="device-container">
                <div id="canvas-placeholder">في انتظار استقبال أول كود مترجم من محررك...</div>
            </div>

            <script>
                const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
                let socket;

                function connect() {
                    socket = new WebSocket(protocol + '//' + window.location.host);
                    const statusDiv = document.getElementById('status');

                    socket.onopen = () => {
                        statusDiv.innerText = "⚡ المترجم استيقظ بنجاح - بانتظار الأكواد...";
                        statusDiv.style.color = "#00ffcc";
                        socket.send(JSON.stringify({ event: 'INIT_PROJECT' }));
                    };

                    socket.onmessage = (event) => {
                        const packet = JSON.parse(event.data);
                        if (packet.event === 'HOT_RELOAD_DELTA') {
                            statusDiv.innerText = "🔥 تم التحديث الفوري (Hot Reload) بنجاح!";
                            statusDiv.style.color = "#28a745";
                            document.getElementById('canvas-placeholder').innerText = "تطبيق فلاتر يعمل حياً الآن!";
                        }
                    };

                    socket.onclose = () => {
                        statusDiv.innerText = "⏳ السيرفر في وضع النوم... جاري إيقاظه وتحميل فلاتر من جديد...";
                        statusDiv.style.color = "#ffcc00";
                        setTimeout(connect, 5000); // إعادة المحاولة التلقائية كل 5 ثوانٍ حتى ينهض كولاب
                    };
                }
                connect();
            </script>
        </body>
        </html>
    `);
});

function startIncrementalCompiler(projectPath) {
    const mainDartPath = path.join(projectPath, 'lib/main.dart');
    const outputPath = path.join(projectPath, 'build/output.dill');

    if (!fs.existsSync(mainDartPath)) {
        fs.mkdirSync(path.dirname(mainDartPath), { recursive: true });
        fs.writeFileSync(mainDartPath, "void main() {}");
    }

    frontendServerProcess = spawn('dart', [
        FRONTEND_SERVER,
        '--sdk-root', PATCHED_SDK,
        '--incremental',
        '--target=flutter',
        '--output-dill', outputPath,
        mainDartPath
    ]);

    frontendServerProcess.stdout.on('data', (data) => {
        const output = data.toString();
        if (output.includes('result')) {
            const deltaDillPath = outputPath + '.incremental.dill';
            if (fs.existsSync(deltaDillPath)) {
                const deltaBuffer = fs.readFileSync(deltaDillPath);
                if (currentWsClient && currentWsClient.readyState === WebSocket.OPEN) {
                    currentWsClient.send(JSON.stringify({
                        event: 'HOT_RELOAD_DELTA',
                        blob: deltaBuffer.toString('base64')
                    }));
                }
            }
        }
    });
}

wss.on('connection', (ws) => {
    currentWsClient = ws;
    ws.on('message', (message) => {
        const packet = JSON.parse(message);
        const projectPath = '/tmp/app';

        if (packet.event === 'INIT_PROJECT') {
            startIncrementalCompiler(projectPath);
        }

        if (packet.event === 'CODE_CHANGED') {
            const targetFile = path.join(projectPath, packet.fileRelativePath || 'lib/main.dart');
            fs.mkdirSync(path.dirname(targetFile), { recursive: true });
            fs.writeFileSync(targetFile, packet.newCode);
            if (frontendServerProcess) {
                frontendServerProcess.stdin.write('compile ' + targetFile + '\n');
            }
        }
    });
});

server.listen(port, () => console.log(`🚀 SDK Node Server Active on Port ${port}`));
