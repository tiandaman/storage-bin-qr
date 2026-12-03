// A small system tray status icon for Storage bins. It only reads status and opens links.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.ServiceProcess;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

static class Program
{
    [STAThread]
    static void Main()
    {
        bool first;
        using (new Mutex(true, @"Local\StorageBinsTray", out first))
        {
            if (!first) return;
            Application.EnableVisualStyles();
            Application.Run(new TrayContext());
        }
    }
}

sealed class Status
{
    public bool App, Database, Tailscale;
    public string LastBackup;
    public bool Healthy { get { return App && Database && Tailscale; } }
}

sealed class TrayContext : ApplicationContext
{
    static readonly string Home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "StorageBins");

    readonly NotifyIcon tray = new NotifyIcon();
    readonly ContextMenuStrip menu = new ContextMenuStrip();
    readonly ToolStripMenuItem appLine = Line(), databaseLine = Line(), tailscaleLine = Line(), backupLine = Line();
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 15000 };
    bool? shownHealthy;
    int checking;

    [DllImport("user32.dll")]
    static extern bool DestroyIcon(IntPtr handle);

    static ToolStripMenuItem Line() { return new ToolStripMenuItem { Enabled = false }; }

    public TrayContext()
    {
        var open = new ToolStripMenuItem("Open Storage bins", null, delegate { OpenApp(); }) { Font = new Font(SystemFonts.MenuFont, FontStyle.Bold) };
        menu.Items.Add(open);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.AddRange(new ToolStripItem[] { appLine, databaseLine, tailscaleLine, backupLine });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Open backups folder", null, delegate { OpenBackups(); });
        menu.Items.Add("Hide this icon", null, delegate { Quit(); });
        var handle = menu.Handle; // Creates the window used to return to the UI thread.
        GC.KeepAlive(handle);

        tray.ContextMenuStrip = menu;
        tray.DoubleClick += delegate { OpenApp(); };
        tray.Text = "Storage bins: checking";
        SetIcon(true);
        tray.Visible = true;

        timer.Tick += delegate { Refresh(); };
        timer.Start();
        Refresh();
    }

    void Refresh()
    {
        if (Interlocked.Exchange(ref checking, 1) == 1) return;
        ThreadPool.QueueUserWorkItem(delegate
        {
            var status = Check();
            try { menu.BeginInvoke((Action)(() => Show(status))); }
            catch (InvalidOperationException) { /* Closing. */ }
            Interlocked.Exchange(ref checking, 0);
        });
    }

    static Status Check()
    {
        return new Status
        {
            App = AppResponds(),
            Database = ServiceRunning("postgresql-17"),
            Tailscale = ServiceRunning("Tailscale"),
            LastBackup = ReadLastBackup(),
        };
    }

    static bool AppResponds()
    {
        try
        {
            var request = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:8787/health");
            request.Timeout = 4000;
            request.Proxy = null;
            using (var response = (HttpWebResponse)request.GetResponse()) return response.StatusCode == HttpStatusCode.OK;
        }
        catch (WebException) { return false; }
    }

    static bool ServiceRunning(string name)
    {
        try { using (var service = new ServiceController(name)) return service.Status == ServiceControllerStatus.Running; }
        catch (InvalidOperationException) { return false; }
    }

    static string ReadLastBackup()
    {
        try
        {
            var last = File.ReadLines(Path.Combine(Home, "backup.log")).LastOrDefault();
            if (last == null || last.Length < 20) return "No backup yet";
            var result = last.Substring(20).StartsWith("OK") ? "" : " failed";
            DateTime when;
            return DateTime.TryParse(last.Substring(0, 19), out when)
                ? "Last backup" + result + ": " + when.ToString("MMM d, h:mm tt")
                : "Last backup" + result;
        }
        catch (IOException) { return "No backup yet"; }
        catch (UnauthorizedAccessException) { return "Backup status unavailable"; }
    }

    void Show(Status status)
    {
        appLine.Text = "App server: " + (status.App ? "running" : "not responding");
        databaseLine.Text = "Database: " + (status.Database ? "running" : "stopped");
        tailscaleLine.Text = "iPhone link: " + (status.Tailscale ? "running" : "stopped");
        backupLine.Text = status.LastBackup;
        tray.Text = status.Healthy ? "Storage bins: running" : "Storage bins: needs attention";
        if (shownHealthy != status.Healthy)
        {
            SetIcon(status.Healthy);
            shownHealthy = status.Healthy;
        }
    }

    void SetIcon(bool healthy)
    {
        using (var bitmap = new Bitmap(32, 32))
        using (var g = Graphics.FromImage(bitmap))
        using (var yellow = new SolidBrush(Color.FromArgb(255, 203, 5)))
        using (var dark = new SolidBrush(Color.FromArgb(22, 24, 26)))
        using (var dot = new SolidBrush(healthy ? Color.FromArgb(46, 190, 100) : Color.FromArgb(230, 50, 40)))
        using (var ring = new Pen(Color.White, 2))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.FillRectangle(yellow, 1, 1, 30, 30);
            g.FillRectangle(dark, 6, 8, 20, 5);
            g.FillRectangle(dark, 8, 14, 16, 12);
            g.FillEllipse(dot, 18, 18, 13, 13);
            g.DrawEllipse(ring, 18, 18, 13, 13);
            var handle = bitmap.GetHicon();
            var previous = tray.Icon;
            using (var temporary = Icon.FromHandle(handle)) tray.Icon = (Icon)temporary.Clone();
            DestroyIcon(handle);
            if (previous != null) previous.Dispose();
        }
    }

    static void OpenApp()
    {
        try
        {
            var config = File.ReadAllText(Path.Combine(Home, "config.json"));
            var match = Regex.Match(config, "\"publicUrl\"\\s*:\\s*\"(https?://[^\"]+)\"");
            Process.Start(match.Success ? match.Groups[1].Value : "http://localhost:8787");
        }
        catch (Exception error) { MessageBox.Show(error.Message, "Storage bins"); }
    }

    static void OpenBackups()
    {
        var oneDrive = Environment.GetEnvironmentVariable("OneDrive");
        var folder = oneDrive == null ? null : Path.Combine(oneDrive, @"Documents\Storage-QR\Backups");
        if (folder != null && Directory.Exists(folder)) Process.Start("explorer.exe", "\"" + folder + "\"");
        else MessageBox.Show("The backups folder wasn't found.", "Storage bins");
    }

    void Quit()
    {
        timer.Stop();
        tray.Visible = false;
        tray.Dispose();
        ExitThread();
    }
}
