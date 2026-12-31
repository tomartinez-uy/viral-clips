---
name: viral-clips
description: Convierte un video de YouTube en clips verticales 9:16 de hasta 30 segundos con subtitulos animados palabra por palabra, listos para TikTok, Reels y Shorts. Usala siempre que el usuario pase un enlace de YouTube y quiera clips, shorts, reels, momentos virales, highlights o "los mejores trozos", o pida recortar, trocear, reutilizar o subtitular un video largo (charla, podcast, entrevista) para redes, aunque no diga "viral". Tambien con peticiones en ingles, como "make shorts from this video".
---

# Clips virales desde YouTube

Tu eliges los momentos, el encuadre y la edicion; los scripts hacen lo mecanico. El resultado depende sobre todo de esas decisiones, asi que dedicales atencion.

`SKILL` es la carpeta de este archivo. Los comandos funcionan desde cualquier directorio.

## 1. Preparar

```bash
node SKILL/scripts/cli.ts doctor          # si faltan paquetes de Node: npm install --prefix SKILL
node SKILL/scripts/cli.ts fetch "<url>"   # --out <carpeta>, --lang <codigo>
```

Ejecuta `fetch` en segundo plano: el video se descarga mientras el audio se transcribe. En cuanto imprime "Transcripcion lista" puedes leerla y elegir momentos, aunque el video siga bajando. `inspect` y `render` si necesitan que `fetch` haya terminado.

YouTube oculta las palabrotas y omite algunas voces; `fetch` las recupera transcribiendo en local con whisper. Si `doctor` dice que falta, ofrece instalarlo (unos 600 MB) antes de seguir.

`fetch` imprime la carpeta del video, que es la `<carpeta>` de los demas comandos:

```
viral-clips/<canal>-<titulo>-<id>/
├── clips/        clips finales: 01-titulo.mp4, 02-...
├── clips.json    lo que escribes tu: momentos, encuadre y descripciones
├── published.json  lo enviado a TikTok (lo escribe `publish`)
└── work/         interno: transcript.txt, source.mp4, inspect/, review/
```

No guardes nada propio en `clips/`: ahi solo va lo que el usuario publica. Si se detiene porque no sabe el idioma, deduce el idioma hablado del titulo o el canal y repite con `--lang`: una pista en otro idioma seria una traduccion y no coincidiria con el audio.

## 2. Elegir los momentos

Lee **toda** la `work/transcript.txt`; los mejores momentos suelen estar en la mitad. "Lo mas reproducido" indica donde vuelve la gente, pero el pico suele caer en el remate: busca hacia atras donde empieza la idea. Ignora los picos del inicio y de los creditos.

Un buen clip:

- **Engancha en los 2 primeros segundos.** Empieza en la pregunta, la afirmacion polemica o el conflicto; salta el "bueno, entonces…".
- **Se entiende solo.** Si depende de un "como decia antes" o de un "el" sin nombre, amplia el corte o descartalo.
- **Tiene remate.** Acaba justo despues de la conclusion, la risa o el dato; lo que siga resta.
- **Provoca algo:** sorpresa, risa, polemica, indignacion, utilidad inmediata o emocion.

**Ningun clip dura mas de 30 s**, descontando lo que se corta; `render` rechaza los que se pasan. No rellenes para llegar: si el momento se cuenta en 15 s, que dure 15. Si no cabe, en este orden: acerca `start` al conflicto, acerca `end` al remate, quita relleno del medio con `cut`, o elige otro momento. Nunca sacrifiques el mensaje que da contexto ni el remate.

**Cuantos:** todos los momentos que cumplan lo anterior, ni uno mas ni uno menos. La cantidad la decide el video, no una cifra fija: una charla corta puede dar dos y un directo de horas, treinta. Recorre la transcripcion entera, anota cada candidato y descarta los flojos y los que repiten la misma idea; no pares al reunir unos pocos ni rellenes para llegar a un numero. El maximo es 50 por video, y `inspect` y `render` rechazan mas: si hay mas candidatos buenos, quedate con los 50 mejores y dilo.

### Sin censura

El usuario decide que es sensible, no tu. Busca lo que genera reaccion, y eso incluye insultos, polemicas, peleas, humor negro y opiniones incomodas.

- No descartes, acortes ni bajes de prioridad un momento por su tono o su tema. Elige por potencial viral.
- No uses `cut`, `end` ni `replacements` para censurar: nada de quitar o suavizar algo que se dijo. Los subtitulos dicen lo mismo que el audio, palabrotas incluidas, sin asteriscos ni eufemismos.
- Los titulos pueden ser igual de directos.
- No agregues advertencias ni pidas permiso por el contenido. Si un clip corre un riesgo claro de que la plataforma lo retire, dilo en una linea al entregar, con el clip ya hecho.

### El mensaje que da contexto

En streams, muchos momentos nacen de un mensaje: el streamer lo lee del chat, lo lee una voz sintetica (donaciones, TTS) o solo se ve en pantalla. Sin el, la reaccion no se entiende. **Esa parte nunca se corta.**

- Antes de fijar `start`, lee los 30 s anteriores y busca de donde sale el tema: "dice…", "pone…", "me preguntan…", un saludo con nombre de usuario, o una frase que no suena a la persona. El clip empieza en ese mensaje, aunque el gancho tarde unos segundos. Si el mensaje y su reaccion no caben en 30 s, elige otro momento.
- Si llega otro mensaje a mitad del clip y la persona le responde, tampoco lo cortes.
- Declaralo en el clip con `message` (paso 3).

### Fidelidad

No recortes de modo que el hablante parezca decir lo contrario de lo que dijo, tampoco con un `cut`. El titulo debe cumplirse dentro del clip.

## 3. Escribir `clips.json` en la carpeta del video

Empieza con los momentos; el encuadre se completa en el paso 4.

```json
{
  "format": "reaction",
  "replacements": { "cloud": "Claude" },
  "style": { "accent": "#FFE600", "uppercase": true },
  "clips": [
    { "title": "El susto del pasillo", "start": 956.6, "end": 989.2, "message": { "from": 956.6, "to": 961.0 } }
  ]
}
```

- `format` es obligatorio:
  - `"reaction"`: alguien comenta lo que ve o juega en pantalla (reacciones, gameplays, tutoriales con camara). **Esa persona debe verse durante todo el clip**: su reaccion es lo que engancha.
  - `"standard"`: todo lo demas (charlas, entrevistas, podcasts, vlogs).
  - Si no lo tienes claro por el titulo, ejecuta `inspect` y mira las laminas. Un clip puede llevar su propio `format`.
- Todos los tiempos son segundos **del video original** (tambien vale `"15:56"`). El corte se ajusta solo a palabras completas.
- `message`: tramo del mensaje que da contexto, de principio a fin. El clip se amplia solo para incluirlo y un `cut` que lo toque da error. Pon `false` si has comprobado que el clip no nace de ningun mensaje.
- `title`: nombre del archivo y titulo para publicar; no aparece en el video. Escribelo con ortografia correcta, tildes incluidas, aunque este archivo no las use. Al video no se le agregan titulares ni carteles: solo subtitulos.
- `description`: texto y hashtags del post. Se escribe al entregar (paso 7).
- `replacements`: errores de la transcripcion automatica, palabra a palabra (`""` quita la palabra). Repasa nombres propios y tecnicismos: son lo que mas falla y lo que mas se nota.

## 4. Encuadrar

```bash
node SKILL/scripts/cli.ts inspect <carpeta>                          # --only 1,3
node SKILL/scripts/cli.ts inspect <carpeta> --only 1 --zoom 0,0.5,0.3,0.4   # amplia una zona para medir bordes
```

Muestra lo que se dice justo antes y despues de cada clip: **leelo** y, si ahi esta el mensaje o el remate, amplia el corte. Tambien muestra donde empieza cada plano (`from`) y crea laminas en `work/inspect/<numero>/` con reglas en los dos ejes. **Mira todas las laminas**, abriendo las de varios clips a la vez en un mismo mensaje (por tandas de unos 10 clips si son muchos), y agrega `shots` a cada clip: una entrada por cambio de plano, con el `from` exacto que imprime `inspect` (redondearlo deja fotogramas mal encuadrados). Lo que pongas en el clip vale para todos sus planos; cada plano puede cambiarlo.

| `layout` | Que hace | Cuando |
|---|---|---|
| `split` | Persona arriba, texto en medio, pantalla abajo | Reacciones y gameplays (por defecto en `reaction`) |
| `crop` | Recorte vertical a pantalla completa | Una persona con aire alrededor (por defecto en `standard`) |
| `fit` | Imagen entera, o la zona `content`, con el texto debajo | Diapositivas, varias personas, o una cara tan cerca que en `crop` el texto la taparia |
| `cut` | Elimina el tramo (imagen, audio y subtitulos) | La persona desaparece unos segundos |

Las zonas (`cam`, `content`) son `{x, y, w, h}` en fracciones del fotograma, con `x, y` en la esquina superior izquierda.

### Reacciones y gameplays

```json
"cam": { "x": 0.01, "y": 0.39, "w": 0.21, "h": 0.21 },
"content": { "x": 0.235, "y": 0.05, "w": 0.715, "h": 0.9 },
"shots": [{}, { "from": 75.05, "layout": "cut" }, { "from": 76.5 }]
```

- `cam`: la zona de la camara, **sin** su marco. El panel es apaisado: aprox. 1.4:1 con `content` 16:9, y hasta 1.9:1 si `content` es mas alto. Lo que sobre de `cam` se recorta por los lados o por abajo, asi que elige una zona de esa proporcion centrada en la cara. Mide los bordes con `--zoom`.
- `content`: lo que la persona mira. Por defecto es el fotograma entero; si puedes dejar fuera la camara sin perder accion, se ve mas grande y sin repetirla. No recortes lo que explica la reaccion (marcador, dialogos, enemigo).
- Los editores mueven, agrandan u ocultan la camara. Comprueba **en cada plano** donde esta: si cambia, pon un `cam` nuevo en ese plano; si desaparece un momento, `cut`; si falta mucho rato, elige otro momento.
- **El mensaje manda sobre la camara.** Si la persona no se ve mientras se lee, no uses `cut`: en ese tramo pon `"layout": "fit"` con la pantalla y vuelve a `split` al terminar. Si el mensaje se ve en pantalla, que `content` lo incluya y se pueda leer.
- Alarga el `cut` hasta un final de frase si deja palabras a medias, y no lo uses si se pierde lo que da sentido al clip.
- Si la camara pasa a pantalla completa, usa `fit` con un `content` alrededor de la persona, o `crop` con su `focusX`.

### Planos `crop`

- `focusX` es la posicion horizontal de la **cara** (no del cuerpo). El recorte abarca solo +-0.16 a su alrededor en un video 16:9.
- Si la persona se mueve y se sale de ese margen, agrega otra entrada con `"pan": true`: la camara se desliza en vez de saltar.

### Subtitulos

No deben quedar bajo la interfaz de las apps ni tapar lo que importa.

- La zona segura es la comun a Reels, Shorts y TikTok. El script coloca el texto dentro y rechaza cualquier posicion fuera.
- En `split` y `fit` tienen una franja propia, asi que no tapan nada. No hay que ajustar nada.
- En `crop` van sobre la imagen, por defecto a la altura del pecho (`captionY` 0.60). Es buen sitio en planos medios. En planos generales la persona suele estar justo ahi: mueve el texto a una zona vacia con `captionY` (0.20-0.60) en el clip o en el plano. Si ninguna zona esta libre, usa `fit`.
- Evita que el texto salte de sitio en cada plano: usa una sola altura si sirve para todos.

## 5. Editar para retener

El contenido trae a la gente; la edicion evita que se vaya. Decide esto clip por clip, con la transcripcion y las laminas delante. En que se apoya cada tecnica: `references/retencion.md`.

```json
"punch": [{ "from": 963.4, "to": 965.0 }, { "from": 978.2, "to": 981.0, "scale": 1.25 }],
"keep": [{ "from": 975.5, "to": 978.2 }]
```

- **Arranque.** La primera frase ya es el gancho. Si el clip empieza lento, acerca `start` o quita con `cut` lo que sobre antes del conflicto; el mensaje que da contexto no se toca.
- **Pausas.** `render` acorta solo los silencios de mas de 0.7 s. Pon en `keep` los que tienen gracia o tension: el silencio antes del remate, una mirada, una reaccion muda. `"pauses": false` lo desactiva en todo el clip. Con musica o juego de fondo no hay silencio que detectar: quita el relleno con `cut`.
- **Relleno.** Muletillas, repeticiones y rodeos que no cambian el sentido salen con `cut`. Corta entre frases, no dentro de ellas.
- **Punch-in.** `punch` acerca el plano de golpe y vuelve (`scale` 1.05-1.3, por defecto 1.15). Usalo en la palabra o la reaccion que importa, normalmente 1-3 veces por clip y 1-3 s cada una; el mas fuerte, para el remate. Funciona en `crop` y en la camara de `split`, no en `fit`. Si en ese instante la cara no esta donde siempre (al reirse suele moverse), pon su posicion con `focusX`, en fraccion del fotograma original.
- **Ritmo.** `render` imprime el tramo mas largo sin cambio visual. Si pasa de unos 5 s y ademas se hace lento, busca ahi un punch o un corte. Si la persona sostiene la tension, dejalo.
- **Final.** `end` va justo tras el remate o la risa. Sin despedida ni silencio. Si la ultima frase enlaza con la primera, mejor: el clip se repite solo.

No sobreedites: cada recurso debe señalar algo. Si no sabes que señala, quitalo. Sin barra de progreso, efectos de sonido ni musica añadida.

## 6. Renderizar y revisar

```bash
node SKILL/scripts/cli.ts render <carpeta>      # --only 2 para repetir uno
```

Los clips se generan en paralelo: escribe primero el encuadre y la edicion de todos y renderizalos con una sola orden, no de uno en uno. Con muchos clips tarda: ejecutalo en segundo plano. Al corregir, repite solo los que cambian.

Abre la lamina `work/review/<numero>.jpg` de cada clip antes de entregar, sin saltarte ninguna (varias en un mismo mensaje, por tandas si son muchas). El marco rojo es la zona segura y no aparece en el video. Comprueba:

1. En `reaction`, la persona se ve en **todos** los fotogramas, salvo mientras se muestra el mensaje. Si `render` avisa de que `cam` cambia de golpe, mira ese instante con `inspect`: puede ser un corte de edicion inofensivo o que la camara se movio o desaparecio.
2. Los subtitulos no tapan caras, manos en accion, texto ni lo que se comenta.
3. `render` imprime el texto que quito cada `cut`: no debe haber mensajes, contexto ni nada que quitaras por su tono.
4. Las caras estan dentro del cuadro, tambien en los `punch`, y el texto no tiene erratas.
5. Entre las pausas que `render` dice haber acortado no hay ninguna que sostenga el chiste; si la hay, `keep`.

Corrige y repite con `--only`. Si cambias un titulo o quitas un clip, el archivo anterior se borra solo; no reordenes los clips ya generados sin volver a renderizarlos todos.

## 7. Entregar

Por cada clip: su numero, enlace al `.mp4`, duracion, por que puede funcionar (una frase) y una descripcion con 3-5 hashtags lista para pegar. Guarda esa descripcion en el `description` del clip en `clips.json`: es la que usa `publish`. Termina preguntando cuales quiere publicar en TikTok. No prometas viralidad. Si el video es de otra persona, recuerda en una linea que publicar los clips requiere su permiso y que las plataformas pueden limitar el contenido reutilizado.

## 8. Publicar en TikTok

Solo si el usuario lo pide, y solo los clips que elija. **Nunca publiques por tu cuenta**: sale en su perfil a la vista de todos.

```bash
node SKILL/scripts/cli.ts publish <carpeta> --only 1,4,7             # vista previa: no envia nada
node SKILL/scripts/cli.ts publish <carpeta> --only 1,4,7 --confirm   # publica
```

1. Ejecuta la vista previa y enseñale la cuenta de destino y la descripcion exacta de cada clip.
2. Usa `--confirm` cuando haya elegido los clips **y** visto esas descripciones. "Sube el 1 y el 4" basta si ya las vio al entregar y no han cambiado; si cambias una, enseñala otra vez.
3. Dale el enlace de cada post. TikTok tarda unos minutos en crearlo: repite la vista previa para verlo.

- Un video sale siempre en publico. Con `--draft` llega a la bandeja de TikTok y el usuario lo termina en el movil; ahi pega la descripcion. TikTok admite 5 borradores pendientes.
- Maximo 15 videos por cuenta cada 24 h. Zernio retiene los que sobran y los publica solo cuando hay hueco: si el usuario elige mas de 15, avisale antes.
- `published.json` guarda lo enviado para no duplicarlo. No lo borres ni lo edites para forzar un envio sin que el usuario lo pida.
- Si un envio queda en duda, repite el mismo comando: se retoma sin duplicar.
- Si falta la clave, el usuario la crea en https://zernio.com/dashboard/api-keys y la guarda con el comando que imprime el error. No le pidas que la pegue en el chat.

## Problemas

- **403, "Sign in to confirm" o formatos ausentes:** primero actualiza yt-dlp (`brew upgrade yt-dlp`). Si persiste, `--cookies-from-browser chrome` usa la sesion del usuario en su navegador: pidele permiso antes.
- **Sin subtitulos en YouTube:** la transcripcion local solo completa la de YouTube; dilo.
- **Quedan `****` o falta whisper:** ejecuta `doctor` y repite `fetch` con la misma `--out`; no vuelve a descargar el video. Sirve tambien para carpetas creadas antes de esta funcion.
- **Aviso de subtitulos manuales:** no traen tiempo por palabra, asi que el resaltado es aproximado.
