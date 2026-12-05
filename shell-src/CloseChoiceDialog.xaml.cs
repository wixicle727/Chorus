using System.Windows;

namespace ChorusDesktop;

/// <summary>Asks whether closing should minimise to the tray or quit.</summary>
public partial class CloseChoiceDialog : Window
{
    public CloseChoiceDialog(string currentAction)
    {
        InitializeComponent();

        if (currentAction is "exit") ExitChoice.IsChecked = true;
        else TrayChoice.IsChecked = true;
    }

    /// <summary>"tray" or "exit", whichever the user picked.</summary>
    public string Choice => ExitChoice.IsChecked == true ? "exit" : "tray";

    /// <summary>True when the user wants this answer applied silently next time.</summary>
    public bool Remember => RememberChoice.IsChecked == true;

    private void OnConfirm(object sender, RoutedEventArgs e)
    {
        DialogResult = true;
    }

    private void OnCancel(object sender, RoutedEventArgs e)
    {
        DialogResult = false;
    }
}
