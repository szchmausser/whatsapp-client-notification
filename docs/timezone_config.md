# Guía de configuración de zonas horarias (timezone)

Guía práctica para configurar correctamente las fechas/horas en proyectos que usan
Node.js + ORM + MySQL, basada en el caso real de `+4h` resuelto en este repositorio.

> El objetivo no es "que todo coincida", sino **definir un sistema de verdad único
> y convertir solo en la frontera de visualización**.

---

## 1. Conceptos fundamentales

### 1.1 Instante vs. hora de pared

Hay dos formas de representar el tiempo, y confundirlas es la raíz de todos los bugs de zona horaria:

| Concepto | Qué es | Ejemplo |
|---|---|---|
| **Instante** | Punto absoluto en el tiempo, igual en todo el planeta | `1787169003` (epoch) o `2026-08-19T19:50:03Z` |
| **Hora de pared** | Representación legible que SOLO tiene sentido con una zona | `15:50:03` (sin zona es un número sin significado) |

Un bug de timezone es siempre lo mismo: **alguien trató una hora de pared como si
perteneciera a una zona que no era**. En este proyecto, el ORM generó una hora de
pared en UTC y MySQL la interpretó como si fuera local (-04:00).

### 1.2 `new Date()` en JavaScript

Un `Date` de JS es un **instante**. Los métodos que le apliques deciden qué hora de pared obtienes:

```js
const d = new Date();          // instante (en Venezuela, UTC-4)
d.toISOString();               // "2026-08-19T19:50:03Z"  → hora de pared UTC
d.toString();                  // "Wed Aug 19 2026 15:50:03 GMT-0400" → hora local
d.getHours();                  // 15 → componente LOCAL
d.getUTCHours();               // 19 → componente UTC
```

**Regla:** saber qué método usa tu capa de persistencia es el primer chequeo.

---

## 2. Los actores de la cadena (cada uno con su zona)

```
┌─────────────────┐   cadena UTC/local?   ┌──────────────────┐   zona de sesión   ┌─────────────────┐
│    Proceso      │ ────────────────────► │      MySQL       │ ─────────────────► │     Lector      │
│  (Node + ORM)   │                       │  (TIMESTAMP/DATE)│                    │ (Workbench, BI, │
└─────────────────┘                       └──────────────────┘                    │  UI, otras apps)│
   TZ del proceso /                           @@session.time_zone                    su propia zona
   TZ env / Docker (UTC)
```

| Actor | Qué decide | Cómo se consulta |
|---|---|---|
| **Proceso / ORM** | Qué cadena envía: hora local de la máquina o UTC | Leer el código del driver/ORM (ver §4) |
| **MySQL** | Cómo interpreta la cadena recibida y cómo la devuelve | `SELECT @@global.time_zone, @@session.time_zone, @@system_time_zone` |
| **Lector** | En qué zona te muestra el valor | Configuración del cliente (Workbench, DBeaver, BI) |

**Lección clave del caso real:** el ORM es una capa que transforma fechas por su
cuenta. Una prueba con el driver crudo (`mysql2.execute`) dio correcta, pero
drizzle por encima convertía a UTC. **La capa que escribe es la que manda:
no la asumas, léela.**

---

## 3. La regla de oro: UNA zona canónica

No intentes que todas las capas "coincidan entre sí". Define **una sola zona de
verdad** y convierte únicamente donde el humano ve el dato.

### Opción A — Todo en UTC (recomendada, estándar de la industria)

- El ORM envía el instante en UTC (p. ej. `toISOString()`).
- La sesión de MySQL se fija a `'+00:00'` (por conexión del pool, no global si hay más apps).
- Se almacena el **instante correcto**.
- La conversión a hora local ocurre SOLO en el display:
  `CONVERT_TZ(created_at, '+00:00', '-04:00')` o la zona configurada en el cliente.

Ventajas: no depende de la zona de la máquina, ni de Docker, ni de DST.

### Opción B — Todo en la zona local

- Cada capa en la misma zona local (máquina, ORM y servidor).

Funciona… hasta que alguien mueve la máquina, un contenedor nace en UTC, o la zona
tiene horario de verano. Frágil; solo aceptable para proyectos de un solo entorno.

---

## 4. Checklist de setup (los 3 cheques obligatorios)

| # | Qué chequear | Cómo |
|---|---|---|
| 1 | **¿Qué envía el ORM?** | Leer el driver/ORM: ¿`toISOString()` (UTC) o componentes locales (`getHours()`)? |
| 2 | **¿Zona de sesión del MySQL?** | `SELECT @@global.time_zone, @@session.time_zone, @@system_time_zone, NOW(), UTC_TIMESTAMP()` — la diferencia `TIMEDIFF(NOW(), UTC_TIMESTAMP())` es el offset real |
| 3 | **¿Zona del proceso?** | `TZ` env, zona del sistema operativo, o contenedor Docker (por defecto nace en UTC) |

Ejemplo de chequeo #1 — drizzle-orm (caso de este proyecto):

```js
// node_modules/drizzle-orm/mysql-core/columns/timestamp.js
mapToDriverValue(value) {
  return value.toISOString().slice(0, -1).replace("T", " ");
}
// → SIEMPRE envía hora de pared UTC, sin importar la zona de la máquina.
```

### 4.1 El cheque definitivo: prueba de ida y vuelta con epoch

El epoch es **independiente de la zona**: si el instante guardado es correcto, el
epoch coincidirá sin importar en qué zona se lea. Comparar cadenas no basta.

```ts
const now = new Date();
await db.insert(tabla).values({ ts: now });

// Luego, en SQL:
// SELECT UNIX_TIMESTAMP(ts) AS stored, <epoch esperado>
// Debe cumplirse: stored === Math.floor(now.getTime() / 1000)
```

Si los epochs coinciden, el instante se guardó bien. Este fue el test que destapó
la verdad en el caso real: la prueba con el driver crudo pasaba, pero la prueba
con el ORM (la capa real de escritura) fallaba.

---

## 5. TIMESTAMP vs. DATETIME en MySQL

| Tipo | Comportamiento | Consecuencia |
|---|---|---|
| `TIMESTAMP` | Guarda **UTC internamente** y convierte según la sesión en cada escritura/lectura | El mismo string puede almacenarse distinto según `@@session.time_zone` |
| `DATETIME` | Guarda la cadena **tal cual**, sin conversión | El valor es literal; la interpretación queda de lado del lector |

**El mismo ORM escribiendo UTC produce resultados distintos según el tipo de columna.**
Elegir el tipo de columna también es una decisión de timezone.

---

## 6. Trampas comunes

1. **Docker = UTC por defecto.** Si el ORM envía hora local y el contenedor nace en UTC, se envía UTC sin cambiar nada en el código.
2. **`NOW()` ≠ `UTC_TIMESTAMP()`** salvo que la sesión sea UTC. No uses uno para validar el otro sin conocer la sesión.
3. **El "arreglo de resta fija" solo sirve sin DST.** La corrección `- INTERVAL 4 HOUR` de este proyecto funcionó porque Venezuela no tiene horario de verano y el offset fue constante. En una zona con DST, un shift fijo corrompe medio año de datos.
4. **El cambio global afecta a todos.** `default-time-zone` en el servidor toca TODAS las apps de ese MySQL. Prefiere fijar la sesión por conexión del pool de cada app.
5. **Los consumidores de la BD también leen.** Un BI, otro servicio o un humano con Workbench tienen su propia zona. Los datos correctos en UTC se ven "mal" si el lector no convierte.
6. **No asumas el comportamiento del ORM a partir del driver.** Prueba siempre la capa real que persiste.

---

## 7. Caso real: el bug de `+4h` en este proyecto

### Síntoma

`created_at` y `classified_at` de `dispatch_notifications` (y `messages.created_at`,
`chats.created_at`) aparecían **4 horas adelantados** respecto a la hora local real.

### Cadena del bug

1. La app escribe `createdAt: new Date()` (instante).
2. drizzle-orm serializa con `toISOString()` → envía hora de pared **UTC** (`19:50:03`).
3. La sesión de MySQL era `SYSTEM` = Venezuela (-04:00) → interpreta `19:50:03` **como local**.
4. MySQL guarda `23:50:03` UTC (instante incorrecto: +4h).
5. Al leer, devuelve `19:50:03` = hora local real + 4h.

### Evidencia

```sql
-- Sesión: SYSTEM (Venezuela, -04:00)
SELECT @@session.time_zone;                -- SYSTEM
SELECT TIMEDIFF(NOW(), UTC_TIMESTAMP());   -- -04:00:00

-- Fila 219: el mensaje llegó a las 14:37:49 local
SELECT FROM_UNIXTIME(timestamp) AS msg_local, created_at
FROM dispatch_notifications WHERE id = 219;
-- msg_local: 2026-08-19 14:37:49
-- created_at: 2026-08-19 18:37:50   ← +4h
```

### Fix aplicado

1. **Escritura** — alinear la sesión del pool a UTC en `src/db/index.ts`:

```ts
// Drizzle serializa timestamps como UTC (toISOString). Alineamos la sesión a UTC
// para que el servidor guarde el instante correcto en lugar de interpretar la
// cadena UTC como hora local.
pool.pool.on("connection", (conn) => {
  conn.query("SET time_zone = '+00:00'", (err) => {
    if (err) {
      console.error("[db] failed to set session time_zone:", err.message);
    }
  });
});
```

2. **Datos existentes** — se encontraban guardados como `instante_real_UTC + 4h`.
   Corrección en transacción (válida solo porque el offset fue constante, sin DST):

```sql
UPDATE messages SET created_at = created_at - INTERVAL 4 HOUR;
UPDATE dispatch_notifications
  SET created_at = created_at - INTERVAL 4 HOUR,
      classified_at = classified_at - INTERVAL 4 HOUR,
      sent_at = IFNULL(sent_at - INTERVAL 4 HOUR, NULL),
      updated_at = IFNULL(updated_at - INTERVAL 4 HOUR, NULL);
UPDATE chats SET created_at = created_at - INTERVAL 4 HOUR;
```

3. **Verificación** — epoch round-trip correcto, muestras alineadas con
   `FROM_UNIXTIME(timestamp)` y 0 filas en el futuro.

### Estado final

- Los mensajes nuevos se guardan con el instante correcto.
- Las lecturas crudas en sesión local (-04:00) muestran la hora local correcta.
- Las lecturas del ORM (drizzle) interpretan los valores como UTC, consistente
  con la escritura.
- **Siempre:** respaldo completo antes de cualquier corrección sobre datos de producción.

---

## 8. Checklist final para un proyecto nuevo

1. Decidir la zona canónica: **UTC** (recomendado) o una zona de negocio explícita.
2. Leer el ORM/driver: ¿envía UTC o local? Anotarlo en la documentación del proyecto.
3. Fijar la sesión del pool de la app (no el server global si hay más apps) a la
   zona canónica: `SET time_zone = '+00:00'`.
4. Validar con **epoch round-trip**, no con cadenas.
5. Definir cómo se convierte en el display (CONVERT_TZ o cliente).
6. Revisar los demás consumidores de la misma base (BI, otros servicios).
7. Documentar la decisión aquí o en el README del proyecto.