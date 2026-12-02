"use strict";

// U.S. retail anchors are advertised new item prices before tax and shipping.
// Completed sales carry individual dates and state their shipping basis.
{
  const reviewedOn = "2026-12-01";
  const retail = (title, price, url) => ({ title, price, url, observedOn: reviewedOn });
  const sold = (title, price, soldOn, url) => ({ title, price, soldOn, url, observedOn: reviewedOn });
  globalThis.priceBenchmarks = [
    {
      id: "xbox-wireless-controller",
      label: "Microsoft Xbox Wireless Controller, standard Series X|S model",
      sourceType: "new-retail-anchor",
      assumption: "Assumes one working Microsoft Series X|S-generation wireless controller in a regular color, with its battery cover. Stick drift, a missing cover, customization or an Elite model changes the comparison.",
      reviewedOn,
      sources: [
        retail("Microsoft Store Xbox Wireless Controller, Carbon Black", 49.06,
          "https://www.microsoft.com/en-us/d/xbox-wireless-controller/8xn59crbsqgz"),
        retail("Target Xbox Wireless Controller, Carbon Black, advertised sale price", 42.99,
          "https://www.target.com/p/-/A-80744784")
      ]
    },
    {
      id: "dualsense",
      label: "Sony PS5 DualSense, standard wireless controller",
      sourceType: "new-retail-anchor",
      assumption: "Assumes a working standard DualSense, ordinary color, with functioning sticks, triggers and battery. Edge, limited editions and PS4 DualShock controllers have different values.",
      reviewedOn,
      sources: [
        retail("Target Sony DualSense for PlayStation 5, white/black, advertised sale price", 54.99,
          "https://www.target.com/p/-/A-81114477")
      ]
    },
    {
      id: "wireless-gamepad",
      label: "Budget third-party wireless gamepad",
      sourceType: "new-retail-anchor",
      assumption: "Assumes one working third-party Bluetooth or wireless PC/Android controller. Verify compatibility and any required receiver. First-party console, pro and collector controllers need separate comparisons.",
      reviewedOn,
      sources: [
        retail("GameSir Nova Lite wireless controller, midnight blue", 24.99,
          "https://gamesir.com/products/gamesir-nova-lite/buy?variant=44392647557354"),
        retail("8BitDo Ultimate 2C Wireless Controller for PC", 29.99,
          "https://shop.8bitdo.com/products/8bitdo-ultimate-2c-wireless-controller")
      ]
    },
    {
      id: "nintendo-switch-lite",
      label: "Nintendo Switch Lite handheld with charger",
      sourceType: "used-sales",
      assumption: "Three U.S. sales of working standard-color Switch Lite handhelds with a charger, graded good or mint. The displayed sale prices include domestic shipping before buyer tax. Game bundles, modified and special-edition hardware need separate comparisons.",
      reviewedOn,
      sources: [
        sold("Swappa: blue Switch Lite with charger, good condition", 103, "2026-10-31",
          "https://swappa.com/listing/view/LAJO27542"),
        sold("Swappa: turquoise Switch Lite with charger, light screen scratches", 100, "2026-10-15",
          "https://swappa.com/listing/view/LAKD30644"),
        sold("Swappa: turquoise Switch Lite with original charger, mint condition", 78, "2026-10-10",
          "https://swappa.com/listing/view/LAKV90953")
      ]
    },
    {
      id: "backpack",
      label: "Basic everyday backpack",
      sourceType: "new-retail-anchor",
      assumption: "Assumes one ordinary school or commuter daypack with intact straps and working zippers. Designer, technical trekking and specialty-equipment packs need separate comparisons.",
      reviewedOn,
      sources: [
        retail("Target marketplace K-Cliffs 18-inch basic daypack, one backpack", 19.99,
          "https://www.target.com/p/-/A-1006881987")
      ]
    },
    {
      id: "basketball",
      label: "Full-size recreational outdoor basketball",
      sourceType: "new-retail-anchor",
      assumption: "Assumes one ordinary size 7 (29.5-inch) outdoor basketball that holds air. Signed, game-used, premium indoor and children's basketballs have different values.",
      reviewedOn,
      sources: [
        retail("Target Wilson NBA DRV 29.5-inch outdoor basketball", 15.99,
          "https://www.target.com/p/-/A-82153660")
      ]
    },
    {
      id: "toaster",
      label: "Basic two-slice pop-up toaster",
      sourceType: "new-retail-anchor",
      assumption: "Assumes one clean, working two-slot countertop toaster with intact cord. Four-slice models, designer appliances and toaster ovens need separate comparisons.",
      reviewedOn,
      sources: [
        retail("Walmart Mainstays black two-slice toaster with crumb tray", 12.33,
          "https://www.walmart.com/ip/Mainstays-2-Slice-Toaster-with-6-Shade-Settings-and-Removable-Crumb-Tray-Black/1233603801")
      ]
    },
    {
      id: "raspberry-pi-pico-2",
      label: "Raspberry Pi Pico 2, bare board (SC1631)",
      sourceType: "new-retail-anchor",
      assumption: "Assumes one working Raspberry Pi Pico 2 (SC1631) with its onboard micro-USB connector and no soldered pin headers. Wireless, header-equipped, damaged or modified boards and kits need separate comparisons.",
      reviewedOn,
      sources: [
        retail("Raspberry Pi Pico 2 datasheet, SC1631 US list price", 5,
          "https://pip-assets.raspberrypi.com/categories/1005-raspberry-pi-pico-2/documents/RP-008299-DS-3-pico-2-datasheet.pdf#page=20"),
        retail("PiShop US, Raspberry Pi Pico 2 bare board", 5,
          "https://www.pishop.us/product/raspberry-pi-pico-2/")
      ]
    },
    {
      id: "headphones",
      label: "Basic over-ear headphones",
      sourceType: "new-retail-anchor",
      assumption: "Assumes one working, entry-level pair with clean, intact ear pads. The references span wired and wireless designs. A confirmed premium model, active noise cancellation, or damaged pads can change the price.",
      reviewedOn,
      sources: [
        retail("Target heyday folding wireless over-ear headphones", 24.99,
          "https://www.target.com/p/-/A-1012017782"),
        retail("JLab Studio Pro wired over-ear headphones", 30,
          "https://www.jlab.com/products/studio-pro-over-ear-headphones-black")
      ]
    },
    {
      id: "mug",
      label: "Plain ceramic coffee mug",
      sourceType: "new-retail-anchor",
      assumption: "Assumes one ordinary, intact stoneware mug in a local handoff. Sets, handmade pottery, collectible designs and insulated travel mugs have different replacement costs.",
      reviewedOn,
      sources: [
        retail("Mainstays white glazed stoneware mug, 12 oz", 1.48,
          "https://business.walmart.com/ip/Mainstays-Glazed-White-Stoneware-12-Ounces-Mug/211142390"),
        retail("IKEA FÄRGRIK white stoneware mug, 8.5 oz", 2,
          "https://www.ikea.com/us/en/p/faergrik-mug-stoneware-white-60143992/")
      ]
    },
    {
      id: "controller",
      label: "Basic wired USB PC gamepad",
      sourceType: "new-retail-anchor",
      assumption: "Assumes one working, budget wired PC controller with a usable cable. A first-party console controller, wireless model, or drifting stick changes this comparison.",
      reviewedOn,
      sources: [
        retail("Logitech F310 wired gamepad, advertised price", 14.99,
          "https://www.logitechg.com/en-us/shop/p/f310-gamepad"),
        retail("8BitDo Ultimate 2C wired controller", 19.99,
          "https://shop.8bitdo.com/products/8bitdo-ultimate-2c-wired-controller")
      ]
    },
    {
      id: "drill",
      label: "Budget cordless drill/driver, bare tool",
      sourceType: "new-retail-anchor",
      assumption: "Assumes one working, budget-class 20V cordless drill/driver body. The reference excludes the battery and charger. A kit, hammer drill, impact driver, or professional-grade tool needs its own comparison.",
      reviewedOn,
      sources: [
        retail("Harbor Freight BAUER 20V 1/2-inch drill/driver, tool only", 39.99,
          "https://www.harborfreight.com/brands/bauer/drills/20v-brushless-cordless-12-in-drilldriver-tool-only-58952.html")
      ]
    },
    {
      id: "keyboard",
      label: "Basic wired office keyboard",
      sourceType: "new-retail-anchor",
      assumption: "Assumes one working, full-size wired office keyboard with all keys. Mechanical, gaming and wireless keyboards can have materially different values.",
      reviewedOn,
      sources: [
        retail("Logitech K120 full-size wired USB keyboard", 12.99,
          "https://www.logitech.com/en-us/shop/p/k120-usb-standard-computer")
      ]
    },
    {
      id: "mouse",
      label: "Basic wired optical mouse",
      sourceType: "new-retail-anchor",
      assumption: "Assumes one working, standard wired USB mouse. Gaming mice, wireless mice and ergonomic specialty models need separate comparisons.",
      reviewedOn,
      sources: [
        retail("Logitech M100 wired optical USB mouse", 9.99,
          "https://www.logitech.com/en-us/shop/p/m100-usb-mouse")
      ]
    }
  ];
}

