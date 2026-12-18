/**
 * Cola por clave: las tareas con la MISMA clave (el mismo cliente) se ejecutan una
 * detrás de otra, en el orden en que llegaron; las de claves distintas, en paralelo.
 *
 * Por qué: si un cliente manda "sí" dos veces seguidas, el segundo mensaje debe ver
 * el historial y el borrador que dejó el primero, no procesarse al mismo tiempo.
 * (La transacción del pedido ya impide un pedido doble; la cola mantiene además el
 * orden lógico de la conversación.)
 *
 * Límite: vive en la memoria de UN proceso. Con varias instancias del servidor haría
 * falta un bloqueo compartido (p. ej. Redis); queda documentado en escalabilidad.
 */
export function createKeyedQueue() {
  /** clave -> promesa de la última tarea encolada */
  const tails = new Map();

  return {
    /**
     * Encola fn para la clave. Devuelve lo que devuelva fn (o su error).
     * Un error de una tarea no bloquea a las siguientes de la misma clave.
     */
    run(key, fn) {
      const previous = tails.get(key) ?? Promise.resolve();
      const current = previous.then(() => fn());
      // La cola sigue aunque esta tarea falle; el error lo recibe quien llamó a run().
      const tail = current.catch(() => {});
      tails.set(key, tail);
      // Al terminar, si nadie más se encoló detrás, se borra la entrada (sin fugas de memoria).
      tail.then(() => {
        if (tails.get(key) === tail) tails.delete(key);
      });
      return current;
    },

    /** Cantidad de claves con tareas en curso o pendientes. */
    get size() {
      return tails.size;
    },

    /** Espera a que terminen todas las tareas encoladas (apagado ordenado). */
    async drain() {
      while (tails.size) await Promise.all([...tails.values()]);
    },
  };
}
