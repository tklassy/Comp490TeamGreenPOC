# Resellio

Team Green’s COMP 490 proof of concept takes a seller from one item photo to a listing they can edit and export. Try the team’s headphone example to see how the app handles a missing brand or model.

![Resellio listing studio with photo upload and the team’s headphone example](docs/listing-studio.png)

## Run locally

From the root of this repository, start the server with Python 3.10 or newer. The demo uses the Python standard library and runs without a package install or an API key.

```powershell
py -3 server.py
```

On macOS or Linux, use `python3 server.py`. Open [Resellio on localhost](http://127.0.0.1:8000). Press `Ctrl+C` in the terminal to stop the server.

## Try the demo

1. Select the sample headphones and identify the item. This path uses a saved result for the team’s example photo and works offline.
2. Review the suggested category and color. The brand and model are unknown. Leave them blank or enter details you can verify from the item.
3. Confirm the details to generate a draft. Edit the title or description, then copy the listing or download it as a text file.

You can also upload your own JPEG, PNG or WebP file up to 8 MiB and fill in the details manually. The listing draft uses the details you confirm. Pricing research and direct marketplace publishing are future work.

## Try live identification

Set `OPENAI_API_KEY` in the environment of the terminal running the server, then restart it. `OPENAI_MODEL` can select another model that supports image input and structured outputs. The default is `gpt-4.1-mini`.

Choose a photo and request identification. The Python server sends the image to OpenAI and validates the returned fields before displaying them. The API key stays on the server. Live requests use the configured account’s API billing. The sample and manual paths run locally.

## Project layout

| Path | Purpose |
| --- | --- |
| `server.py` | Serves the web app and handles identification requests |
| `web/` | Photo selection, editable review, listing generation and export |
| `tests/` | Backend regression tests with simulated provider responses |

Run the tests from the repository root.

```powershell
py -3 -m unittest discover -s tests -v
```

The headphone photo is the example used in Team Green’s first presentation. [Project roadmap](https://tklassy.github.io/Comp490TeamGreenWebpage/roadmap.html) · [Source photo](https://github.com/tklassy/Comp490TeamGreenWebpage/blob/main/assets/headphones.webp)
