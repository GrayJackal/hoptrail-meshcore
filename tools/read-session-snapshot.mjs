import WebSocket from 'ws';

const dashboardUrl = process.argv[2];
if (!dashboardUrl) throw new Error('Give the address of the running app, for example http://127.0.0.1:8770/');
const webSocket = new WebSocket(dashboardUrl.replace(/^http/, 'ws').replace(/\/$/, '') + '/session');
webSocket.on('message', (data) => {
  const update = JSON.parse(data.toString());
  if (update.type !== 'snapshot') return;
  const { connection, companion, contacts, channels, messages, settings } = update.snapshot;
  console.log(JSON.stringify({ connected: connection.isConnected, problem: connection.problem, radio: companion?.name, contacts: contacts.length, channels: channels.map((channel) => channel.name), messages: messages.length, connectionSetting: settings.connection }));
  webSocket.close();
});
webSocket.on('error', (error) => { console.log('not reachable:', error.message); process.exit(1); });
