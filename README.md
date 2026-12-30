# Toma a Tiempo

Recordatorio de medicamentos gratis, sin registro. Escribes tus medicinas y los avisos llegan a tu propio calendario.

**[Abrir la app](https://toma.bervo.es/)** · [Qué es y cómo funciona](https://www.bervo.es/lo-que-creamos/toma-a-tiempo/)

Es un desarrollo sencillo de [Bervo](https://www.bervo.es/), una agencia de experiencias audiovisuales. No es nuestro negocio: lo hicimos para nosotros y lo compartimos por si le sirve a alguien más. Puedes ver el resto en [Lo que creamos](https://www.bervo.es/lo-que-creamos/).

## Qué hace

- Tomas diarias, cada X horas, en días alternos o una vez por semana, con fecha de fin o de forma continua.
- Un aviso de prueba para comprobar que tu calendario suena.
- Avisos en Google Calendar, o en Apple y Outlook con un archivo `.ics`.
- Se instala en el teléfono y abre sin internet.
- Copia de seguridad en un archivo que guarda cada persona.

## Privacidad

No hay servidor, cuentas ni base de datos. Los datos se quedan en el navegador de cada persona y solo salen hacia su calendario cuando ella lo pide. [Detalles](privacidad/index.html).

## Usarla en tu ordenador

No necesita instalación ni compilación. Descarga el proyecto y, en su carpeta:

```bash
python3 -m http.server 8080
```

Abre `http://localhost:8080`. Para publicarla, sube los archivos a cualquier hosting estático con HTTPS. Usa un dominio o subdominio propio: el navegador comparte los datos guardados entre todas las páginas de un mismo dominio.

## Conexión directa con Google (opcional)

Sin configurar nada, cada toma se añade a Google Calendar con un enlace. Para que la app también pueda actualizar y borrar los avisos:

1. Crea un proyecto en [Google Cloud](https://console.cloud.google.com/) y activa **Google Calendar API**.
2. Configura la pantalla de consentimiento con el permiso `calendar.events`.
3. Crea un ID de cliente OAuth de tipo **Aplicación web** y añade tu dominio en «Orígenes de JavaScript autorizados».
4. Pega el ID en `config.js`.

Para abrirla a cualquier persona, Google tiene que verificar tu proyecto. Hasta entonces solo entran los usuarios de prueba que añadas.

## Aviso

No es un producto sanitario. No recomienda dosis ni comprueba interacciones, y un aviso puede fallar. Sigue las indicaciones de tu médico o farmacéutico.

## Licencia

[MIT](LICENSE). El nombre y el logotipo de Bervo no forman parte de la licencia.
