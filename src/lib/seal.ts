/**
 * Tranca uma senha com a chave pública do robô (RSA-OAEP, SHA-256) no próprio navegador.
 * Só o computador do robô, que guarda a chave privada no cofre do Windows, consegue destrancar.
 * A senha nunca é gravada no navegador nem enviada aberta ao servidor.
 */
export async function sealSecret(publicKey: JsonWebKey, secret: string): Promise<string> {
  if (!secret) throw new Error('Senha vazia')
  if (publicKey.kty !== 'RSA' || 'd' in publicKey) throw new Error('Chave do robô inválida')
  const { alg: _alg, key_ops: _ops, use: _use, ...jwk } = publicKey
  const key = await crypto.subtle.importKey('jwk', { ...jwk, ext: true }, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt'])
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, key, new TextEncoder().encode(secret)))
  let binary = ''
  for (const byte of sealed) binary += String.fromCharCode(byte)
  return btoa(binary)
}
