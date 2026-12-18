const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** true si el host es esta misma máquina (no hay red de por medio). */
export function isLocalHostname(hostname) {
  return LOCAL_HOSTNAMES.has(String(hostname).toLowerCase());
}

/** true si la URL apunta a esta misma máquina. Una URL inválida no es local. */
export function isLocalUrl(url) {
  try {
    return isLocalHostname(new URL(url).hostname);
  } catch {
    return false;
  }
}
