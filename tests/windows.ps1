param([string]$Launcher, [string]$Application)

$version = (Get-Content -Raw package.json | ConvertFrom-Json).version
Add-Type -AssemblyName System.Drawing
foreach ($file in $Launcher, $Application) {
	$info = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($file)
	if ($info.ProductName -ne 'D3' -or $info.FileDescription -notlike 'D3*' -or
		$info.FileVersion -ne $version -or $info.ProductVersion -notin @($version, "$version.0")) {
		throw "Unexpected D3 metadata in $file $info"
	}

	# Check the shell icon against the teal field above the lettering.
	$icon = [System.Drawing.Icon]::ExtractAssociatedIcon($file)
	$image = $icon.ToBitmap()
	try {
		$color = $image.GetPixel(($image.Width / 2), ($image.Height / 5))
		if ($color.A -ne 255 -or [Math]::Abs($color.R - 16) -gt 12 -or
			[Math]::Abs($color.G - 85) -gt 12 -or [Math]::Abs($color.B - 80) -gt 12) {
			throw "Unexpected shell icon in $file ($color)"
		}
	} finally {
		$image.Dispose()
		$icon.Dispose()
	}
}
