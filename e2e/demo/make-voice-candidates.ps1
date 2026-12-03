# Generates candidate voice clips with the built-in Windows voices (SSML prosody variations).
param([string]$Out = "$PSScriptRoot\voice-candidates")
Add-Type -AssemblyName System.Speech
New-Item -ItemType Directory -Force $Out | Out-Null
$texts = @{
  happy = "I just got back from the beach with my friends. It was such a wonderful day, I feel so happy and relaxed."
  sad   = "I feel so alone today. Nothing I do seems to matter, and I just keep thinking about how much I miss her."
  angry = "I am so angry. My manager blamed me for his mistake in front of everyone, and it is completely unfair."
  calm  = "Today was a quiet day. I went for a walk, made some tea, and read a few chapters of my book."
}
$styles = @{
  normal  = @{ rate = "medium"; pitch = "medium"; volume = "medium" }
  excited = @{ rate = "fast";   pitch = "x-high"; volume = "loud" }
  low     = @{ rate = "slow";   pitch = "x-low";  volume = "soft" }
  loud    = @{ rate = "fast";   pitch = "low";    volume = "x-loud" }
}
$voices = @("Microsoft David Desktop", "Microsoft Zira Desktop", "Microsoft Hazel Desktop")
foreach ($v in $voices) {
  foreach ($t in $texts.Keys) {
    foreach ($st in $styles.Keys) {
      $p = $styles[$st]
      $ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='$v'><prosody rate='$($p.rate)' pitch='$($p.pitch)' volume='$($p.volume)'>$($texts[$t])</prosody></voice></speak>"
      $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
      $file = Join-Path $Out ("{0}_{1}_{2}.wav" -f $t, $st, ($v -split ' ')[1].ToLower())
      $synth.SetOutputToWaveFile($file)
      $synth.SpeakSsml($ssml)
      $synth.Dispose()
    }
  }
}
Get-ChildItem $Out -Filter *.wav | Measure-Object | ForEach-Object { "$($_.Count) clips in $Out" }
