using System;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading;
using Windows.AI.MachineLearning;
using Windows.Foundation;
using Windows.Graphics.Imaging;
using Windows.Media;
using Windows.Storage.Streams;

// Compiled locally against the WinRT metadata shipped with Windows.
internal sealed class WindowsClassifier
{
    private const int MaxBytes = 8 * 1024 * 1024;
    private const long MaxPixels = 48000000;

    [MTAThread]
    private static int Main(string[] args)
    {
        if (args.Length != 2) return 1;
        try
        {
            using (var model = LearningModel.LoadFromFilePath(args[0]))
            using (var session = new LearningModelSession(model, new LearningModelDevice(LearningModelDeviceKind.Cpu)))
            {
                if (args[1] == "probe") return 0;
                if (args[1] != "identify") return 1;
                using (var stream = new InMemoryRandomAccessStream())
                {
                    SoftwareBitmap bitmap;
                    try { bitmap = ReadPhoto(stream); }
                    catch (Exception) { return 2; }
                    using (bitmap)
                    using (var frame = VideoFrame.CreateWithSoftwareBitmap(bitmap))
                    {
                        var binding = new LearningModelBinding(session);
                        binding.Bind("data_0", ImageFeatureValue.CreateFromVideoFrame(frame));
                        var results = session.Evaluate(binding, "resellio");
                        var output = (TensorFloat)results.Outputs["softmaxout_1"];
                        var scores = output.GetAsVectorView();
                        foreach (var result in scores.Select((score, index) => new { score, index })
                                                     .OrderByDescending(result => result.score).Take(2))
                        {
                            Console.WriteLine(string.Format(CultureInfo.InvariantCulture, "{0} {1:R}", result.index, result.score));
                        }
                    }
                }
            }
            return 0;
        }
        catch (Exception) { return 1; }
    }

    private static SoftwareBitmap ReadPhoto(InMemoryRandomAccessStream stream)
    {
        int count = 0;
        using (var output = stream.GetOutputStreamAt(0))
        using (var writer = new DataWriter(output))
        using (var input = Console.OpenStandardInput())
        {
            var buffer = new byte[65536];
            int read;
            while ((read = input.Read(buffer, 0, buffer.Length)) > 0)
            {
                count += read;
                if (count > MaxBytes) throw new InvalidDataException();
                if (read == buffer.Length) writer.WriteBytes(buffer);
                else
                {
                    var chunk = new byte[read];
                    System.Buffer.BlockCopy(buffer, 0, chunk, 0, read);
                    writer.WriteBytes(chunk);
                }
            }
            if (count == 0) throw new InvalidDataException();
            Finish<uint>(writer.StoreAsync());
        }
        stream.Seek(0);
        var decoder = Finish(BitmapDecoder.CreateAsync(stream));
        if ((long)decoder.PixelWidth * decoder.PixelHeight > MaxPixels) throw new InvalidDataException();
        // Decode only enough pixels for the classifier, honoring a phone photo's orientation.
        var transform = new BitmapTransform();
        double scale = Math.Min(1.0, 768.0 / Math.Max(decoder.PixelWidth, decoder.PixelHeight));
        transform.ScaledWidth = (uint)Math.Max(1, Math.Round(decoder.PixelWidth * scale));
        transform.ScaledHeight = (uint)Math.Max(1, Math.Round(decoder.PixelHeight * scale));
        return Finish(decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied,
            transform, ExifOrientationMode.RespectExifOrientation, ColorManagementMode.DoNotColorManage));
    }

    private static T Finish<T>(IAsyncOperation<T> operation)
    {
        using (var done = new ManualResetEventSlim())
        {
            operation.Completed = (sender, status) => done.Set();
            done.Wait();
            return operation.GetResults();
        }
    }
}
