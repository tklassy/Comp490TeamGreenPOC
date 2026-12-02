# Earlier on-device classifier

This earlier prototype runs SqueezeNet 1.0 on the Windows CPU to suggest a category from a single photo. The current listing studio offers Black Box identification and manual entry. The classifier and its weights are kept here for the standalone test below. A 64-bit Windows 10 (version 1809 or later) or Windows 11 installation with Windows ML and .NET Framework 4.x can run the test using 64-bit Python. On first use, the classifier compiles its adapter using the system C# compiler and loads the model.

The model ranks 1,000 ImageNet classes. Resellio accepts the first class only if it maps to a supported resale category, its score is at least 0.65, and it leads the second class by at least 0.15. These thresholds are heuristics. They have not been calibrated on a resale dataset. The seller can correct the category. Brand, model, color and condition always start empty. Examples of supported classes include a cup, computer keyboard, camera, power drill and acoustic guitar. Headphones have no class in this model.

Uploaded bytes pass to a short-lived child process over standard input. The helper rejects decoded images over 48 megapixels and downsizes large images before classification. At most two classifications run in parallel. Each classification has a 15-second timeout. The system compiler writes the helper into a temporary folder private to the server process. The classifier requires neither disk storage for photos nor external requests.

## Repeat the cup photo test

Save the original JPEG from [TensorFlow’s MobileNet demo](https://raw.githubusercontent.com/tensorflow/tfjs-models/c731b9ebbd6f4c9e8bf99b0df76bbdbf9c25b07f/mobilenet/demo/coffee.jpg). The image is a separate test input.

From the project root, run `python recognition/check_photo.py path-to-coffee.jpg`. The check verifies the photo's SHA-256, runs identification, and expects the category `Cup` with blank brand, model, color and condition.

See [component notices and model provenance](THIRD-PARTY-NOTICES.txt).

