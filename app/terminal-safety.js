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

module.exports = { destructive };
