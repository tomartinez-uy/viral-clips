# viral-clips

Skill de Claude Code: convierte un video de YouTube en clips verticales (1080×1920) de hasta 30 segundos con subtitulos animados.
Claude elige los momentos, el encuadre y la edicion (acercamientos, pausas); Node, yt-dlp y ffmpeg hacen el resto.

## Instalacion

```sh
brew install ffmpeg yt-dlp
npm install
ln -s "$PWD" ~/.claude/skills/viral-clips
npm run doctor
```

Para que los subtitulos incluyan las palabrotas que YouTube oculta y las voces que omite (transcripcion local, gratis):

```sh
brew install whisper.cpp
curl -L --create-dirs -o ~/.cache/whisper/ggml-large-v3-turbo-q5_0.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin   # 574 MB
```

Con `WHISPER_MODEL=/ruta/modelo.bin` se usa otro modelo.

## Uso

En Claude Code: `/viral-clips https://www.youtube.com/watch?v=…`, o simplemente "sacame clips de este video: …".

A mano:

```sh
node scripts/cli.ts fetch "<url>"        # video + transcripcion en ./viral-clips/<canal>-<titulo>-<id>/
# escribe clips.json en esa carpeta (formato en SKILL.md)
node scripts/cli.ts inspect <carpeta>    # laminas para elegir el encuadre
node scripts/cli.ts render <carpeta>     # clips en <carpeta>/clips/
```

## Carpetas

```
viral-clips/<canal>-<titulo>-<id>/
├── clips/          clips finales, listos para publicar
├── clips.json      momentos y encuadre elegidos
└── work/           archivos internos
    ├── source.mp4        video original (lo que mas ocupa)
    ├── transcript.txt    transcripcion legible
    ├── inspect/01/       laminas para encuadrar el clip 1
    └── review/01.jpg     lamina de revision del clip 1
```

Se puede borrar `work/` para liberar espacio; para editar los clips despues, repite `fetch` en la misma carpeta base.
Las carpetas con la estructura anterior se convierten solas la proxima vez que se usan.

## Desarrollo

TypeScript sin compilacion: Node (≥ 22.18) ejecuta los `.ts` directamente.

```sh
npm test    # comprueba tipos y ejecuta los tests
```

La zona segura de los subtitulos esta en `scripts/layout.ts` (`SAFE`): 288 px arriba, 672 abajo, 65 a la izquierda
y 192 a la derecha, sobre 1080x1920. Es el margen mas estricto de Reels, Shorts y TikTok segun las guias para
anuncios; ninguna app publica medidas para videos organicos y su interfaz cambia, asi que conviene revisarlo.

Los subtitulos se dibujan en Node y ffmpeg solo los superpone, asi que no hace falta un ffmpeg con libass
(el de Homebrew no lo trae).

## Limites

- Ningun clip supera los 30 s (`MAX_SECONDS`); `render` rechaza los que se pasan, sin recortarlos por su cuenta.
- Salen tantos clips como momentos buenos tenga el video, con un maximo de 50 (`MAX_CLIPS` en `scripts/plan.ts`).
- El video necesita subtitulos en YouTube, automaticos o manuales; la transcripcion local solo los completa.
- Con subtitulos manuales el resaltado de cada palabra es aproximado.
- Publica solo videos tuyos o con permiso de su autor.
