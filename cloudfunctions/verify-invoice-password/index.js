/* ===== 云函数 verify-invoice-password =====
 *
 * 功能：校验「开票核算」独立登录入口的操作员密码。
 * 安全：密码哈希只存在本云函数内，前端源码不可见；前端只提交明文密码（HTTPS 传输）。
 *       与小程序登录用的 verify-password 采用同一套 werkzeug pbkdf2:sha256 校验逻辑，
 *       但哈希在此处硬编码，避免前端持有哈希后被离线爆破。
 *
 * 入参（event）：
 *   - password {string} 操作员输入的明文密码
 *
 * 返回：
 *   { ok: boolean } — true 表示密码正确
 *
 * 更换密码：重新生成 werkzeug 哈希（pbkdf2:sha256:260000$salt$hex），
 *   替换下方 INVOICE_PASSWORD_HASH，重新部署本函数即可。
 *   生成命令（本机 Node）：
 *     node -e "const c=require('crypto');const pw=process.argv[1];const s=c.randomBytes(12).toString('hex');const d=c.pbkdf2Sync(pw,s,260000,32,'sha256');console.log('pbkdf2:sha256:260000$'+s+'$'+d.toString('hex'));" <新密码>
 */
const crypto = require('crypto');

// ⚠️ 仅存放哈希，绝不存放明文。修改密码只改这一行 + 重新部署。
const INVOICE_PASSWORD_HASH = 'pbkdf2:sha256:260000$981e66a3c0167ae37f88ea46$f4d649eaaa80f0be6a10797f1f5b97a87deccd0f32d677bb5f3c9d5af1da9263';

function verify(password, hash) {
  if (!password || !hash) return false;
  const parts = hash.split('$');
  if (parts.length !== 3) return false;
  const methodParts = parts[0].split(':');
  if (methodParts[0] !== 'pbkdf2' || methodParts[1] !== 'sha256') return false;
  const iterations = parseInt(methodParts[2], 10);
  const salt = parts[1];
  const expected = parts[2];
  const keyLen = Buffer.from(expected, 'hex').length;
  const derived = crypto.pbkdf2Sync(password, salt, iterations, keyLen, 'sha256');
  const actual = derived.toString('hex');
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

exports.main = async (event) => {
  const ok = verify(event && event.password, INVOICE_PASSWORD_HASH);
  return { ok };
};
