const { win32 } = require("node:path");

// Heuristics for the explicitly enabled automatic terminal mode.
const review = [
  /\b(?:rmdir|rd|del|erase|rm|ri|Remove-Item|Clear-Content|Clear-Item|format|diskpart|cipher|takeown|icacls|taskkill|Stop-Process|kill|spps|shutdown|Restart-Computer|bcdedit|setx|Invoke-Expression|iex)\b/i,
  /\b(?:reg\s+(?:delete|add|import|restore)|(?:winget|choco|scoop|pip|npm)\s+uninstall|git\s+(?:push.*--force|reset\s+--hard|clean\s+-\w*[fd]|branch\s+-D)|net\s+(?:user|localgroup|stop|start))/i,
  /\|\s*(?:sh|bash|powershell|pwsh|cmd)\b/i,
  /-(?:EncodedCommand|enc|ec)\b|\b(?:powershell|pwsh)\b.*[ \t]-e\b/i,
  /\bConvert\]\s*::\s*FromBase64String\b|\bScriptBlock\]\s*::\s*Create\s*\(/i,
  /\b(?:Stop|Start|Restart|Set|Suspend|Resume|Pause)-Service\b|\bsc\.exe\s+(?:stop|config|delete|sdset)\b/i,
  /\b(?:New|Set|Remove|Enable|Disable)-NetFirewall|\b(?:Set-ExecutionPolicy|Enable-PSRemoting|Disable-PSRemoting)\b/i,
  /\b(?:Uninstall-\w+|Remove-AppxPackage|Remove-WindowsFeature|Format-Volume|Clear-Disk|Initialize-Disk|Remove-Partition|Clear-RecycleBin)\b/i,
  /\bmsiexec\b.*\/(?:x|uninstall)/i,
  /\bschtasks(?:\.exe)?\s+\/(?:delete|change|create)|\b(?:Register-ScheduledTask|New-ScheduledTaskAction)\b/i,
  /\b(?:New|Set)-ItemProperty\b[\s\S]*[\\/]Run(?:Once)?\b/i,
  /\b(?:Copy|Move)-Item\b[\s\S]*[\\/]Startup\b/i,
];

function destructive(command) {
  if (!command.trim() || review.some((pattern) => pattern.test(command)))
    return true;
  // Treat indirect uses of the hosts file as potential writes.
  return (
    /\bdrivers[\\/]etc[\\/]hosts\b/i.test(command) &&
    !/^[ \t]*Get-Content[ \t]+['"]?[\w.:\\/ -]+['"]?[ \t]*$/i.test(command)
  );
}

const inspections = new Set([
  "pwd",
  "ls",
  "dir",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "rg",
  "which",
  "stat",
  "uname",
  "ps",
  "where",
  "whoami",
  "type",
  "findstr",
  "get-location",
  "get-childitem",
  "get-content",
  "get-item",
  "get-command",
  "get-process",
  "get-date",
  "select-string",
  "select-object",
  "measure-object",
  "test-path",
]);

function requiresReview(command) {
  return (
    /[<>&;\r\n$`(){}]/.test(command) ||
    /\b(?:set-content|add-content|out-file|tee(?:-object)?|export-\w+|new-item|copy-item|move-item|set-item)\b/i.test(
      command,
    ) ||
    /--(?:output|pre|open-files-in-pager|ext-diff|exec-path)|\s-O/.test(
      command,
    ) ||
    /\bgit\b.*\s-o/.test(command) ||
    destructive(command)
  );
}

function programWords(stage) {
  const text = stage.trimStart();
  const quote = text[0];
  let word, subcommand;
  if (quote === '"' || quote === "'") {
    const end = text.indexOf(quote, 1);
    if (end < 0 || (text[end + 1] && !/\s/.test(text[end + 1]))) return [];
    word = text.slice(1, end);
    subcommand = text
      .slice(end + 1)
      .trimStart()
      .split(/\s+/, 1)[0];
  } else [word, subcommand] = text.split(/\s+/, 2);
  const name = (
    win32.isAbsolute(word) ? win32.basename(word) : word
  ).toLowerCase();
  return [name.endsWith(".exe") ? name.slice(0, -4) : name, subcommand];
}

function inspection(stage) {
  const [program, subcommand] = programWords(stage);
  if (program === "git") {
    return ["status", "diff", "log", "show", "ls-files", "rev-parse"].includes(
      subcommand,
    );
  }
  return inspections.has(program);
}

module.exports = { destructive, inspection, programWords, requiresReview };
