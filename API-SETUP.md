# Gemini video API

The Node.js service runs separately from GitHub Pages. It keeps the Gemini API
key on the server, generates an MP4 with Gemini Omni Flash, and converts
postcard requests to animated GIFs with FFmpeg.

When no API endpoint is configured, the website uses a manual Gemini workflow:
it builds a video prompt that the visitor can copy into the Gemini app, then
the video is generated and downloaded there. A Gemini AI Pro subscription does
not provide the API key or pay for API calls.

## Requirements

- A Gemini API key with access to `gemini-omni-1.2-flash` and API billing
  enabled. Google AI Pro benefits in Gemini/Flow do not pay for API calls.
- Google Cloud Run, Cloud Build, Artifact Registry, and Secret Manager enabled
  in a Google Cloud project.
- Node.js 22 and the Google Cloud CLI for local development and deployment.

## Run locally

In PowerShell:

```powershell
$env:GEMINI_API_KEY = "your-key"
$env:ALLOWED_ORIGINS = "https://aleshkagit.github.io"
npm start
```

The health endpoint is `http://localhost:8080/healthz`. The generation endpoint
is `http://localhost:8080/api/generate`.

## Deploy to Cloud Run

1. In Google AI Studio, create a Gemini API key for a project that has video
   model access and API billing configured.
2. In Google Cloud Console, select a project and enable Cloud Run, Cloud Build,
   Artifact Registry, and Secret Manager. Create a Secret Manager secret named
   `gemini-api-key` and add the API key as its value. Do not commit the key or
   put it in frontend JavaScript.
3. Grant the Cloud Run runtime service account permission to access the secret
   (`roles/secretmanager.secretAccessor`).
4. From the project root, deploy:

   ```powershell
   gcloud run deploy teplye-slova-api `
     --source . `
     --region asia-east1 `
     --allow-unauthenticated `
     --max 1 `
     --concurrency 1 `
     --timeout 300 `
     --set-env-vars "ALLOWED_ORIGINS=https://aleshkagit.github.io" `
     --set-secrets "GEMINI_API_KEY=gemini-api-key:latest"
   ```

5. Copy the Cloud Run service URL. Set the `generation-endpoint` meta tag in
   `index.html` to `https://SERVICE-URL/api/generate`, then publish that change
   to GitHub Pages.
6. Open `https://SERVICE-URL/healthz` and confirm it returns `{"status":"ok"}`.

## Cost and abuse controls

Each accepted submission can incur a Gemini API video-generation charge.
Requests are limited to three per client IP and ten in total per 24-hour window
in each running instance. Cloud Run is capped at one instance and one concurrent
request by the deploy command. The in-memory limits reset when the instance
restarts or scales to zero, so they are not a hard spending cap. Set a Google
Cloud budget alert and monitor Gemini API usage before widely sharing the site.

Each accepted request, including a request whose generation later fails,
consumes a limit slot to prevent repeated retries from incurring more charges.
