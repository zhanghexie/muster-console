import nodemailer from 'nodemailer';
import { isAbsolute } from 'node:path';
import { createAccountServer } from './server.mjs';

const env = process.env;
if (process.argv.length > 2 && !(process.argv.length === 3 && process.argv[2] === '--verify-mail')) {
  throw new Error('Usage: node start.mjs [--verify-mail]');
}
function required(key) {
  const value = env['MUSTER_SYNC_' + key]?.trim();
  if (!value) throw new Error('Set MUSTER_SYNC_' + key);
  return value;
}
const database = required('DATABASE');
if (!isAbsolute(database)) throw new Error('Use an absolute path for MUSTER_SYNC_DATABASE');
const port = Number(env.MUSTER_SYNC_PORT ?? 7952);
const mailPort = Number(env.MUSTER_SYNC_SMTP_PORT ?? 465);
if (!Number.isInteger(port) || port < 1024 || port > 65535 ||
    !Number.isInteger(mailPort) || mailPort < 1 || mailPort > 65535) throw new Error('Invalid port');
const from = required('FROM');
const mail = nodemailer.createTransport({
  host: required('SMTP_HOST'), port: mailPort, secure: mailPort !== 587, requireTLS: true,
  auth: { user: required('SMTP_USER'), pass: required('SMTP_PASSWORD') },
  connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000,
  disableFileAccess: true, disableUrlAccess: true, tls: { minVersion: 'TLSv1.2' }
});
process.umask(0o077);
if (process.argv[2] === '--verify-mail') {
  try {
    await mail.verify();
    console.log('SMTP connection and authentication verified. No message sent.');
  } catch {
    console.error('SMTP verification failed. Check TLS, host, port, and sender credentials.');
    process.exitCode = 1;
  } finally { mail.close(); }
} else start();

function start() {
  const server = createAccountServer({
    database,
    pepper: required('PEPPER'),
    trustLocalProxy: env.MUSTER_SYNC_LOCAL_PROXY === '1',
    dailyMailLimit: Number(env.MUSTER_SYNC_DAILY_MAIL_LIMIT ?? 100),
    totalMailLimit: Number(env.MUSTER_SYNC_TOTAL_MAIL_LIMIT ?? 100),
    allowedEmails: env.MUSTER_SYNC_ALLOWED_EMAILS?.split(','),
    async sendCode(email, code, purpose) {
      const action = {
        login: '登录 / Sign in',
        delete: '删除云端账号 / Delete cloud account',
        register: '注册账号 / Create account',
        change: '设置密码并退出其他设备 / Set password and sign out other devices',
        reset: '清空云端数据并重设密码 / Erase cloud data and reset password'
      }[purpose];
      if (!action) throw new Error('Unsupported mail purpose');
      const result = await mail.sendMail({
        from, to: { name: '', address: email }, subject: 'Muster · ' + action,
        text: `Muster · ${action}\n\n验证码 ${code}，5 分钟内有效。请勿转发。如果不是你本人操作，请忽略此邮件。\n\nYour Muster verification code is ${code}. It expires in 5 minutes. Do not share it. If you did not request it, ignore this message.`
      });
      if (result.accepted.length !== 1) throw new Error('Rejected');
    }
  });
  server.listen(port, '127.0.0.1', () => console.log('Muster account service listening on loopback port', port));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
}
