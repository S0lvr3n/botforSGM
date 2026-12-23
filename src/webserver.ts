
import express from 'express';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json());

const httpServer = createServer(app);
const wss = new WebSocketServer({ server: httpServer });

// Serve HTML webpage
app.get('/', (req, res) => {
    res.type('html').send(`
        <!DOCTYPE html>
        <html lang="en">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Serving Greater Manchester</title>
            <style>
                * {
                    box-sizing: border-box;
                }

                body {
                    margin: 0;
                    min-height: 100vh;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    background: #101418;
                    color: #ffffff;
                    font-family: Arial, sans-serif;
                }

                .container {
                    text-align: center;
                    padding: 40px;
                }

                h1 {
                    font-size: clamp(28px, 5vw, 52px);
                    margin-bottom: 15px;
                    letter-spacing: 1px;
                }

                p {
                    color: #aab4be;
                    font-size: 17px;
                }

                .line {
                    width: 90px;
                    height: 4px;
                    background: #31c48d;
                    margin: 25px auto;
                    border-radius: 5px;
                }

                .footer {
                    margin-top: 50px;
                    font-size: 13px;
                    color: #6b7280;
                }
            </style>
        </head>
        <body>
            <main class="container">
                <h1>Serving Greater Manchester</h1>
                <div class="line"></div>
                <p>Official SGM Community Portal</p>
                <p>Website currently under development.</p>
                <div class="footer">
                    &copy; ${new Date().getFullYear()} Serving Greater Manchester
                </div>
            </main>
        </body>
        </html>
    `);
});

// WebSocket support
wss.on('connection', (ws) => {
    console.log('WebSocket client connected');

    ws.send(JSON.stringify({
        type: 'connected',
        message: 'Welcome to Serving Greater Manchester'
    }));

    ws.on('close', () => {
        console.log('WebSocket client disconnected');
    });
});

// Start server
httpServer.listen(PORT, () => {
    console.log(`SGM Website: http://localhost:${PORT}`);
});
