import { createGateway } from './gateway';

const PORT = Number(process.env.PORT ?? 8080);
const DEBUG_ROLES = process.env.DEBUG_ROLES === '1';

const { server, wss } = createGateway({ debugRoles: DEBUG_ROLES });

// A bind failure (e.g. the port is already taken) must be loud and fatal,
// not an unhandled 'error' event that crashes with a bare stack trace. ws
// re-emits the http server's 'error' on the WebSocketServer instance, so BOTH
// need a handler — server.on('error') alone still crashes on EADDRINUSE.
function onServerError(err: NodeJS.ErrnoException): void {
  if (err.code === 'EADDRINUSE') {
    console.error(`[hideseek] 端口 ${PORT} 已被占用（EADDRINUSE），无法启动服务器`);
  } else {
    console.error('[hideseek] 服务器错误:', err);
  }
  process.exit(1);
}
server.on('error', onServerError);
wss.on('error', onServerError);

server.listen(PORT, () => {
  console.log(`[hideseek] server on http://localhost:${PORT} (ws /ws, debug map /debug/map.png)`);
  if (DEBUG_ROLES) console.log('[hideseek] DEBUG_ROLES=1: join.preferRole is honored');
});
