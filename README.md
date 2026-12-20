# Hylium

**Hylium** es un bot modesto y autoalojado para WhatsApp, en desarrollo constante y enfocado en cubrir necesidades básicas del día a día desde un solo lugar: comandos útiles, control de permisos, descargas multimedia de varias redes y un panel web sencillo para administrarlo.

El nombre **Hylium** nace como un guiño a sus dos etapas: *Hydrogen* (Gemini 4 Hydrogen) como base inicial y *Helium* como el impulso posterior que le ha ido dando forma.

---

## Estado actual y comandos

Funciona sobre `@whiskeysockets/baileys@7.2.0` (vinculación por **Pairing Code** de 8 dígitos, sin escanear QR) y guarda sesión, comandos, configuración e historial en **SQLite local** (`./data/bot.sqlite`, mediante `sql.js` en WebAssembly, sin compilación nativa ni bases de datos externas).

### Bot y perfil
- `!perfil` — datos básicos del usuario y contexto actual.
- `!ping` — latencia de respuesta del bot.
- `!status` — estado de conexión, memoria RAM, entorno y versión.
- `!uptime` — tiempo activo desde el último arranque.
- `!ayuda` — listado automático de comandos habilitados.

### Moderación y permisos *(solo propietario)*
- `!permisos` *(alias: `!perms`, `!publico`)* — consulta y activa o desactiva (`on` / `off`) si el bot responde a otras personas, en grupos o en chats privados.

### Descargas multimedia
Todas las descargas respetan los formatos nativos de WhatsApp:
- Los videos se envían reproducibles en **MP4 (H.264/AAC)** con miniatura, no como documento.
- Los audios se envían como **Nota de Voz (PTT OGG/Opus)** con forma de onda, no como archivo MP3.
- Las publicaciones con varias fotos o videos se entregan como **carrusel horizontal nativo** de tarjetas en WhatsApp (dividido en bloques si supera 10 elementos).

| Plataforma | Comando | Alias | Qué hace |
| :--- | :--- | :--- | :--- |
| **YouTube** | `!yt <búsqueda>` | `!ytsearch`, `!buscar` | Busca en YouTube y devuelve los mejores resultados. |
| **YouTube** | `!ytv <url o búsqueda>` | `!video`, `!ytmp4`, `!mp4` | Descarga y envía el video en MP4 nativo. |
| **YouTube** | `!yta <url o búsqueda>` | `!audio`, `!voz`, `!ptt`, `!ytmp3`, `!musica` | Extrae el audio como Nota de Voz (PTT). |
| **YouTube** | `!play <nombre>` | — | Busca y envía el audio directo como Nota de Voz. |
| **TikTok** | `!tt <url>` | `!tiktok`, `!ttv`, `!tiktokv`, `!ttimg`, `!ttfoto`, `!ttfotos`, `!tiktokimg` | Videos sin marca de agua, fotos y *live images*/banners animados en carrusel horizontal. |
| **TikTok** | `!tta <url>` | `!ttaudio`, `!tiktoka`, `!ttvoz` | Extrae el audio como Nota de Voz (PTT). |
| **X (Twitter)** | `!x <url>` | `!tw`, `!twitter`, `!xv`, `!twv`, `!ximg`, `!xfoto`, `!xfotos` | Fotos, videos y GIFs; varias piezas se envían en carrusel horizontal. |
| **X (Twitter)** | `!xa <url>` | `!xaudio`, `!xvoz`, `!twa`, `!twittera` | Extrae el audio de un video como Nota de Voz (PTT). |
| **Instagram** | `!ig <url>` | `!instagram`, `!insta`, `!igv`, `!igdl`, `!igimg`, `!igfoto`, `!igfotos`, `!reel`, `!reels` | Fotos, videos, reels y carruseles (detectando cada elemento por separado sin fiarse solo de `/p/` o `/reel/`). |
| **Instagram** | `!iga <url>` | `!igaudio`, `!igvoz`, `!instaa`, `!instaaudio`, `!reelaudio` | Extrae el audio de reels/videos como Nota de Voz (PTT). Con cookies también accede a la música de fondo en posts de fotos y carruseles con clips mudos. |
| **Facebook** | `!fb <url>` | `!facebook`, `!fbv`, `!fbdl`, `!fbimg`, `!fbfoto`, `!fbfotos`, `!fbreel` | Fotos, videos, reels y publicaciones con varias fotos (soporta enlaces `/share/...`) en carrusel horizontal. |
| **Facebook** | `!fba <url>` | `!fbaudio`, `!fbvoz`, `!facebooka` | Extrae el audio de reels/videos y posts de fotos con música como Nota de Voz (PTT). |
| **Spotify** | `!sp <url, búsqueda o números>` | `!spotify`, `!spdl`, `!spalbum`, `!spaudio` | Descarga canciones (`/track/...`), escanea álbumes (`/album/...`), busca canciones (`!sp <texto>`) o álbumes (`!sp album <texto>`) y permite elegir por número separado por comas (máx. 10). Usa `!sp estado` para verificar cookies. |
| **Pinterest** | `!pin <url o búsqueda>` | `!pinterest`, `!pindl`, `!pinsearch`, `!pinbuscar` | Descarga fotos, videos (MP4/HLS) y carruseles (`pin.it` o `pinterest.com`) o busca imágenes devolviendo hasta 5 en carrusel horizontal. |

> **Nota sobre Instagram:** las publicaciones y reels públicos funcionan sin cookies. Sin embargo, cuando una publicación `/p/` (carrusel de fotos o videos) usa música de fondo de Instagram, la vista pública no incluye esa pista de audio. Al configurar `IG_COOKIES_B64`, el bot puede extraerla en `!iga` e incrustarla automáticamente en los videos mudos de un carrusel en `!ig`.
>
> **Nota sobre Spotify:** incluye detector automático de cookies (`SP_COOKIES_B64` / `SP_COOKIES` / `SP_COOKIES_PATH`). Si están configuradas con `sp_dc`, el bot usa el catálogo oficial de Spotify para las búsquedas; si no hay cookies (o no están vigentes), recurre automáticamente al respaldo público para buscar y a los metadatos públicos de `open.spotify.com/embed`. Como los flujos de audio de Spotify están cifrados con **Widevine DRM** incluso con sesión iniciada, el audio descargado siempre se resuelve en su versión oficial coincidente desde YouTube / YouTube Music (aprovechando `YT_COOKIES_B64` si está configurado). En cualquier álbum o lista de búsqueda puedes responder directo con números separados por comas (ej. `1, 3, 5` o `!sp 1, 3, 5`, hasta 10 seguidas), usar `!sp lista` para volver a verla o `!sp cancelar` para cerrarla.

### Panel web (4 pestañas)
1. **Vincular:** selector de país, validación de número internacional y solicitud del Pairing Code en tiempo real.
2. **Comandos:** filtro por tema, buscador, simulador local y editor de comandos personalizados con variables (`{nombre}`, `{latencia}`, `{hora}`, `{uptime}`, `{ram}`, `{entorno}`, `{args}`, `{lista_comandos}`).
3. **Logs:** eventos en vivo vía Server-Sent Events (SSE) guardados en SQLite.
4. **Ajustes:** prefijo global (`!` o `/`), auto-reconexión, diagnóstico de entorno y **convertidor local** de archivos `cookies.txt` a una sola línea Base64.

---

## Requisitos

- **Node.js `>= 20.19.0`**
- **`ffmpeg` y `ffprobe`** instalados en el sistema (necesarios para convertir notas de voz OGG/Opus, generar miniaturas, verificar pistas de audio y mezclar audio en carruseles).
- **`yt-dlp`** *(opcional, recomendado como respaldo)*: mejora el soporte ante bloqueos o cambios en YouTube y redes sociales.
- **Almacenamiento persistente** para la carpeta `./data` (o la ruta definida en `SQLITE_DB_PATH`).

### Recursos recomendados del servidor

Para mantener el bot estable y evitar sobrecargas según el nivel de uso:

| Escenario | RAM mínima | vCPU recomendada |
| :--- | :--- | :--- |
| **Uso personal casual** | `500 MB` | Básica |
| **Descargas concurrentes / procesos seguidos o en cola** | `1 GB` | `0.60` núcleos |
| **Comunidad de WhatsApp (mayor tráfico)** | `2.5 – 4 GB` | `1.20` núcleos |

> **Nota sobre CPU:** conviene dejar margen de procesador para tolerar picos de uso. La exigencia real durante descargas y conversiones multimedia (`ffmpeg`, generación de miniaturas y notas de voz) golpea sobre todo a la **CPU**, ya que la RAM por sí sola no absorbe esos picos.

---

## Despliegue en un servidor online

El proyecto está preparado para ejecutarse en cualquier servidor Linux o plataforma de hosting Node.js que despliegue desde GitHub (VPS, contenedores, paneles PaaS, etc.).

### Comandos del ciclo de vida

| Paso | Comando |
| :--- | :--- |
| **Instalar dependencias** | `npm install` |
| **Compilar** | `npm run build` |
| **Iniciar en producción** | `npm run start:prod` |

- `npm run build` compila el panel web en `dist/` y el servidor en `dist-server/server.js`.
- `npm run start:prod` ejecuta `scripts/start-prod.mjs` con `NODE_ENV=production`, y compila automáticamente si falta `dist/` o `dist-server/server.js`.
- Asegúrate de conservar el directorio `./data` entre despliegues para no perder la sesión de WhatsApp, los comandos ni el historial.
- Comprobación rápida de salud: `GET /api/gateway/health` (devuelve HTTP `200`).

---

## Variables de entorno

Copia `.env.example` a `.env` (o configúralas directamente en el panel de variables de tu servidor):

```bash
cp .env.example .env
```

Ninguna variable es obligatoria para arrancar el bot, pero varias son importantes en servidores online:

### 1. Configuración general

| Variable | Por defecto | Descripción |
| :--- | :--- | :--- |
| `PORT` | `3000` | Puerto HTTP donde escuchan el panel web y la API. |
| `SQLITE_DB_PATH` | `./data/bot.sqlite` | Ruta del archivo SQLite donde se guardan la sesión de WhatsApp, comandos, ajustes y logs. |
| `BOT_DEFAULT_PREFIX` | `!` | Prefijo inicial al crear la base de datos por primera vez (`!` o `/`). |

### 2. Límites multimedia y binarios

| Variable | Por defecto | Descripción |
| :--- | :--- | :--- |
| `YT_MAX_VIDEO_SECONDS` | `900` | Duración máxima en segundos para descargas de video (15 min). |
| `YT_MAX_AUDIO_SECONDS` | `1500` | Duración máxima en segundos para notas de voz (25 min). |
| `YT_MAX_MEDIA_MB` | `55` | Tamaño máximo en MB permitido por envío multimedia (rango efectivo `10`–`95`). |
| `YT_DLP_PATH` | `yt-dlp` | Ruta personalizada al ejecutable `yt-dlp` si no está en el `PATH` del sistema. |

### 3. Cookies opcionales por plataforma

En cada plataforma existen **tres formas** de pasar cookies (se evalúan en este orden: `*_COOKIES_B64` → `*_COOKIES` → `*_COOKIES_PATH`):

- **`*_COOKIES_B64`** *(recomendado para servidores online)*: archivo `cookies.txt` en formato Netscape convertido a una sola línea en Base64. Puedes generarlo sin subir tus cookies a terceros usando el convertidor local en la pestaña **Ajustes** del panel.
- **`*_COOKIES`**: cabecera `Cookie:` en una sola línea (por ejemplo, `nombre1=valor1; nombre2=valor2`).
- **`*_COOKIES_PATH`**: ruta a un archivo `cookies.txt` (Netscape) dentro del servidor.

| Plataforma | Variables | Cuándo conviene usarlas |
| :--- | :--- | :--- |
| **YouTube** | `YT_COOKIES_B64`<br>`YT_COOKIES`<br>`YT_COOKIES_PATH` | Muy recomendable en servidores online, ya que YouTube suele pedir verificación anti-bot en IPs de centros de datos. Exporta desde **`www.youtube.com`** en escritorio (no `m.youtube.com`) asegurándote de incluir `SAPISID`, `SID` y `LOGIN_INFO`. Los valores `SAPISIDHASH`, `SAPISID1PHASH` y `SAPISID3PHASH` no funcionan. |
| **TikTok** | `TIKTOK_COOKIES_B64`<br>`TIKTOK_COOKIES`<br>`TIKTOK_COOKIES_PATH` | Opcional. El contenido público funciona sin cookies; solo hacen falta si TikTok solicita sesión o verificación. |
| **X (Twitter)** | `X_COOKIES_B64`<br>`X_COOKIES`<br>`X_COOKIES_PATH` | Opcional. Las publicaciones públicas funcionan sin cookies; útiles para contenido privado o restringido (+18) junto con `yt-dlp`. |
| **Instagram** | `IG_COOKIES_B64`<br>`IG_COOKIES`<br>`IG_COOKIES_PATH` | Opcional. Desbloquea publicaciones/reels restringidos, música de fondo en posts de fotos (`!iga`) y audio de fondo para mezclar en carruseles de videos mudos (`!ig`). |
| **Facebook** | `FB_COOKIES_B64`<br>`FB_COOKIES`<br>`FB_COOKIES_PATH` | Opcional. Las publicaciones, reels y carruseles con audio públicos funcionan sin cookies; solo hacen falta para contenido privado o que pida iniciar sesión. |
| **Spotify** | `SP_COOKIES_B64`<br>`SP_COOKIES`<br>`SP_COOKIES_PATH` | Opcional. El detector verifica la cookie `sp_dc` para usar la búsqueda/catálogo oficial de Spotify; si no está presente recurre al respaldo público. El audio siempre se obtiene vía YouTube / YouTube Music debido al cifrado Widevine DRM. |
| **Pinterest** | `PIN_COOKIES_B64`<br>`PIN_COOKIES`<br>`PIN_COOKIES_PATH` | Opcional. Los pines, videos, carruseles y búsquedas públicas funcionan sin cookies; solo se necesitan para contenido privado. |

> **Seguridad:** nunca subas archivos `.env`, `cookies.txt` ni `data/bot.sqlite` a un repositorio público. Las cookies permiten actuar en nombre de tu cuenta; usa una cuenta secundaria si vas a desplegar en la nube.

---

## Vincular WhatsApp

1. Abre el panel web en `http://<IP_O_DOMINIO>:<PORT>`.
2. Ve a la pestaña **Vincular**.
3. Selecciona tu país (o introduce el número completo con código internacional, por ejemplo `+52...`, `+34...`, `+58...`).
4. Pulsa **Siguiente** para generar el **Pairing Code** de 8 caracteres.
5. En tu teléfono entra a **WhatsApp → Dispositivos vinculados → Vincular un dispositivo → Vincular con número de teléfono** e introduce el código antes de que expire.
6. La sesión quedará guardada en `data/bot.sqlite` y se reconectará automáticamente al reiniciar.

---

## Ejecución local o en Termux (Android)

También puedes correr **Hylium** directamente en un teléfono Android usando **Termux** (instalado desde F-Droid o GitHub oficial, no desde Google Play):

```bash
pkg update && pkg upgrade -y
pkg install -y git nodejs-lts ffmpeg yt-dlp cloudflared termux-api

git clone <URL_DE_TU_REPOSITORIO>
cd <CARPETA_DEL_PROYECTO>
npm install
npm run build
npm run start:termux
```

Para mantenerlo activo en segundo plano con PM2:

```bash
termux-wake-lock
npm install -g pm2
pm2 start npm --name hylium --cwd ~/<CARPETA_DEL_PROYECTO> -- run start:prod
pm2 save
```

Y si necesitas acceder al panel desde fuera de tu red local sin abrir puertos:

```bash
cloudflared tunnel --url http://127.0.0.1:3000
```

*(Los túneles rápidos de `trycloudflare.com` cambian de URL al reiniciarse; para una dirección fija, usa un túnel con dominio propio en Cloudflare Zero Trust.)*

---

## Mantenimiento y solución de problemas

### Copia de seguridad y actualización
Toda la información persistente vive en `data/bot.sqlite` (protegida por `.gitignore`).

```bash
mkdir -p backups
cp data/bot.sqlite "backups/bot-$(date +%Y%m%d-%H%M).sqlite"

git pull
npm install
npm run build
pm2 restart hylium
```

### Problemas frecuentes
- **Falta `ffmpeg` / audio no se convierte:** verifica con `ffmpeg -version` y `ffprobe -version` en el servidor.
- **YouTube falla en servidor online:** exporta nuevamente `cookies.txt` desde `www.youtube.com` en escritorio, conviértelo en la pestaña **Ajustes** y actualiza `YT_COOKIES_B64`.
- **Carrusel de Instagram sin audio o `!iga` avisa que no hay pista:** la publicación usa música de fondo que Instagram oculta sin sesión; configura `IG_COOKIES_B64`.
- **`HTTP 404` o no carga el panel:** revisa que el proceso esté encendido, que `npm run build` haya terminado correctamente y verifica `http://127.0.0.1:<PORT>/api/gateway/health`.
- **Sesión cerrada o bloqueada:** en la pestaña **Vincular**, usa **Desvincular y borrar auth** para limpiar las llaves en SQLite y genera un nuevo Pairing Code.
