using System;
using System.IO;
using System.IO.Pipes;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;

namespace ChorusDesktop;

/// <summary>
/// Only one shell may own the tray icon and the engine. A second launch — the
/// tray menu's "Open Chorus" does exactly that when it cannot find the window —
/// should surface the copy that is already running instead of adding a second
/// icon to the tray.
/// </summary>
public partial class App : Application
{
    private const string MutexName = "ChorusDesktopShell.SingleInstance";
    private const string PipeName = "ChorusDesktopShell.Show";

    private Mutex? _instanceMutex;
    private CancellationTokenSource? _listenerCancel;

    protected override void OnStartup(StartupEventArgs e)
    {
        var quitRequested = Array.Exists(e.Args, (arg) => string.Equals(arg, "--quit", StringComparison.OrdinalIgnoreCase));

        _instanceMutex = new Mutex(initiallyOwned: true, MutexName, out var createdNew);
        if (!createdNew)
        {
            SendToRunningCopy(quitRequested ? "quit" : "show");
            Shutdown();
            return;
        }

        if (quitRequested)
        {
            // Nothing was running: quitting an app that is not open is a no-op.
            Shutdown();
            return;
        }

        base.OnStartup(e);
        ListenForRequests();

        var window = new MainWindow();
        MainWindow = window;
        window.Show();
    }

    protected override void OnExit(ExitEventArgs e)
    {
        _listenerCancel?.Cancel();

        try
        {
            _instanceMutex?.ReleaseMutex();
        }
        catch (ApplicationException)
        {
            // This copy never owned the mutex (it handed the launch to the first one).
        }

        _instanceMutex?.Dispose();
        base.OnExit(e);
    }

    /// <summary>
    /// Hands one command to the copy that already owns the mutex: "show" brings
    /// the window back from the tray, "quit" asks it to shut down completely.
    /// </summary>
    private static void SendToRunningCopy(string command)
    {
        try
        {
            using var client = new NamedPipeClientStream(".", PipeName, PipeDirection.Out);
            client.Connect(2000);
            using var writer = new StreamWriter(client) { AutoFlush = true };
            writer.WriteLine(command);
        }
        catch
        {
            // The other copy is wedged or still starting. Leaving quietly beats
            // stacking a second icon, engine and port binding on top of it.
        }
    }

    /// <summary>
    /// Waits for a later launch's request on a background thread. The WPF window
    /// lives on the UI thread, so both commands are marshalled there.
    /// </summary>
    private void ListenForRequests()
    {
        _listenerCancel = new CancellationTokenSource();
        var token = _listenerCancel.Token;

        Task.Run(async () =>
        {
            while (!token.IsCancellationRequested)
            {
                try
                {
                    using var server = new NamedPipeServerStream(
                        PipeName,
                        PipeDirection.In,
                        1,
                        PipeTransmissionMode.Byte,
                        PipeOptions.Asynchronous);

                    await server.WaitForConnectionAsync(token);

                    using var reader = new StreamReader(server);
                    var command = (await reader.ReadLineAsync().WaitAsync(token))?.Trim();

                    if (string.Equals(command, "quit", StringComparison.Ordinal))
                    {
                        _ = Dispatcher.BeginInvoke(new Action(() =>
                        {
                            if (MainWindow is ChorusDesktop.MainWindow quitting) quitting.RequestQuit();
                        }));
                        continue;
                    }

                    if (string.Equals(command, "restart", StringComparison.Ordinal))
                    {
                        _ = Dispatcher.BeginInvoke(new Func<Task>(async () =>
                        {
                            if (MainWindow is ChorusDesktop.MainWindow restarting) await restarting.RestartEngineAsync();
                        }));
                        continue;
                    }

                    if (!string.Equals(command, "show", StringComparison.Ordinal)) continue;

                    _ = Dispatcher.BeginInvoke(new Action(() =>
                    {
                        if (MainWindow is ChorusDesktop.MainWindow window) window.ShowFromTray();
                    }));
                }
                catch (OperationCanceledException)
                {
                    return;
                }
                catch
                {
                    // Another instance is still holding the pipe (restart race).
                    try
                    {
                        await Task.Delay(250, token);
                    }
                    catch (OperationCanceledException)
                    {
                        return;
                    }
                }
            }
        });
    }
}
