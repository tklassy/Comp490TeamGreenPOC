# Resellio

[Resellio Webpage] (https://tklassy.github.io/Comp490TeamGreenWebpage/)

Team Green's COMP 490 proof of concept turns photos of an item into an editable, priced listing and a simulated marketplace post.

![Resellio listing studio with photo upload and the team’s headphone example](docs/listing-studio.png)

## Run locally

### Windows

Double-click **ResellioLauncher.cmd** in the project folder. The launcher finds Python 3.10 or newer, including installations bundled with Unity WebGL. **Open as app** uses an installed copy of Google Chrome or Microsoft Edge.

### Linux

You need a graphical desktop, Python 3.10 or newer, and Tkinter. Open a terminal in the project folder (the one containing `server.py`) and run the launcher.

```sh
python3 ResellioLinuxLauncher
```

You can also run `./ResellioLinuxLauncher` directly. If your ZIP extractor dropped the executable permission, use the Python command above or run `chmod +x ResellioLinuxLauncher` once. **Open as app** uses an installed Chromium, Google Chrome, or Microsoft Edge executable on your path. If the default port is busy, run `python3 ResellioLinuxLauncher --port 8080`.

If Tkinter or a graphical desktop is unavailable, run `python3 server.py --launcher` for terminal controls. Press **K** to enter a key, **O** to request the default browser, or **Enter** to stop the server.

### macOS

**macOS desktop launcher coming soon.** To use the studio now, run `python3 server.py` from the project folder with Python 3.10 or newer. Open [Resellio on localhost](http://127.0.0.1:8000) and press `Ctrl+C` in the terminal when finished.

### Using the Windows and Linux launchers

- Choose **Enter API Key** to paste a key into the masked field before or after starting the studio. Confirm with **Save key** on Windows or **OK** on Linux. The launcher keeps the entered key in memory until it closes. The sample and manual entry work without a key.
- Choose **Open in browser** for your default browser or **Open as app** for a dedicated window. Both use the same local accounts and saved listings. The app window has its own browser profile, so sign in once in each mode.
- Leave the launcher open during use. **Close** or the launcher's **X** stops the server and closes its dedicated app window. Closing just the app window lets you reopen it from the launcher.

For a manual start on Windows, run `py -3 server.py` and open the localhost address printed in the terminal.

## Try the demo

1. From Home, sign in, create a local account, or continue as a guest. Choose **Sell an item** and select or drop up to five photos of the same item. The first photo is the cover. You can add, remove, or reorder photos before choosing **Start**. For an offline walkthrough, use the sample photo with **Enter details manually** to open its prepared details.
2. Review the identification. When you add photos on **Item details**, choose **Identify these additional photos with Black Box** to request suggestions and select which ones to apply. Enter the product name, condition, included accessories, or testing notes. These details carry through to the draft and price check.
3. Choose **Create listing draft**. The amber spinner marks the initial estimate while the price check runs. A completed check has a green outline. Choose a pricing strategy, type an exact asking price, or move the slider in $1 steps. The slider runs from $0 to twice the Resellio recommended price, rounded up to a whole dollar. Its upper limit is $1,000 when the price is unknown, and typing a higher amount extends it.
4. Choose **eBay**, **Facebook Marketplace**, or **OfferUp** and set the destination options. Preview the branded listing and select a thumbnail to inspect that view. Choose **Post simulated listing** to save it to your signed-in account. Guest posts last in the current tab and can be saved by signing in from the preview.
5. Open **Account** and select a saved listing card. **Set new price** offers a manual amount and shortcuts of -30%, -15%, and +15% based on the currently saved price. Select **Save new price** to apply the adjustment. To remove a listing and its photos, choose **Delete** on its card and confirm the listing title in the dialog.

The built-in local demo account uses username `dev` and password `dev`. Anyone using those credentials on the same server shares its listings. Create a separate account for your own history. On Windows, the local database is stored at `%LOCALAPPDATA%\Resellio\accounts.sqlite3`. Uploaded listing photos are saved as resized JPEG previews. Posts stay in Resellio.

Uploads support JPEG, PNG, and WebP, up to 8 MiB per photo and 20 MiB combined. A cover photo and detail shots of the label, condition, or accessories give the seller more evidence to review.

The workflow buttons open the available steps for the current item. Use **Photo** to revisit the selected photo, **Item details** to correct an identification, or **Listing draft** to edit the wording and asking price. Changes to reviewed details update generated copy. Wording and prices you have edited are preserved.

### How the asking price works

Creating a draft starts pricing automatically. The studio first checks the reviewed item against dated sales saved in this repository. The records include selected Xbox consoles with a controller and Sony headphones with a case. Each record links to the original sold listing.

When a qualifying set of completed sales matches the model, condition, and included accessories, the studio uses those prices to suggest a **Quick sale**, **Recommended**, or **Maximum profit** asking price. The three targets are the 25th, 50th, and 75th percentiles of the matching sale prices, including shipping and before tax. Seller fees and expenses still apply. Follow the source links to inspect the sales.

When exact sales are scarce, the Black Box price check estimates a US asking price from the item's type, model, condition, included accessories and the cost of a comparable replacement. One or two matching sales can support an initial estimate. Damaged or untested items are valued as-is. While the check runs, the studio shows a photo or saved reference estimate if available. It fills in the chosen pricing strategy when the result arrives. An amount you type or choose with the slider takes precedence, including zero.

The **price confidence** bar measures the evidence behind the Resellio recommended price, including when you choose a different asking price. Red covers 0-39%, amber 40-79%, and green 80-100%. Recent, closely grouped prices from several distinct matching sales score higher. A Black Box estimate without matching sales scores lower. The reasons beside the bar describe the evidence for the current item. If the item remains unidentifiable or no usable estimate is available, a clearly marked **$1 placeholder** carries 0% confidence. A genuine $1 sale uses the same evidence rules as any other amount.

For an uploaded item, a configured OpenAI API key enables the background check when saved sales are insufficient. Resellio sends the reviewed details and price-relevant notes. If the search cannot provide a usable value, Resellio can make one additional text-only request for an independent estimate. It also double-checks a $1 estimate when no matching sale supports that amount. Both requests may incur API charges. The prepared sample runs offline. Marketplace posting is simulated locally.

## Black Box identification

1. Open the Windows or Linux launcher, choose **Enter API Key**, confirm the masked key, and open either launch mode. Select **Check connection** on the website if you added the key after opening it.
2. Choose or drop the photos, select **Black Box identification** or **Enter details manually**, and press **Start**. Black Box sends the ordered photos together with the [identification prompt](web/assets/recognition-prompt.txt) in one request. Manual entry opens the item details for you to complete. A later check of additional photos includes the new views and up to one earlier photo for context.
3. Before pressing **Start**, open **Advanced** to select the models independently for photo identification, completed-sales research, and the text-only fallback estimate. API usage is billed to the account associated with the key when a request runs.

| Option in the studio | API model |
| --- | --- |
| High - 6.2A (default) | `gpt-6.2-astra` |
| Medium - 6.2S | `gpt-6.2-sol` |
| Low - 6.1T | `gpt-6.1-terra` |

The launcher also accepts `OPENAI_API_KEY` from its environment at startup. The studio sends the selected model for each request with medium reasoning effort. Completed-sales research starts when a draft needs live pricing. The text-only estimate is conditional. The prepared sample can run entirely offline.

## Project layout

| Path | Purpose |
| --- | --- |
| `server.py` | Serves the web app and handles identification requests |
| `desktop_launcher.py` | Windows launcher and masked key entry |
| `ResellioLinuxLauncher` | Linux desktop launcher and masked key entry |
| `accounts.py` | Local accounts, sessions, and saved simulated listings |
| `recognition/` | Price research, estimate validation, and earlier classifier materials |
| `web/` | Photo selection, editable review, listing generation and export |
| `tests/` | Identification, launcher, pricing, and listing-copy regression tests |

Run the tests from the repository root.

```powershell
py -3 -m unittest discover -s tests -v
```

With Node.js installed, run `node --test` from the project folder to check listing copy, seller corrections, price adjustments, and pricing confidence.

The headphone photo is the example used in Team Green’s first presentation. [Project roadmap](https://tklassy.github.io/Comp490TeamGreenWebpage/roadmap.html) · [Source photo](https://github.com/tklassy/Comp490TeamGreenWebpage/blob/main/assets/headphones.webp)
