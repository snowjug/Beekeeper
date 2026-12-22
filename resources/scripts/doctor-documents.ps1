. ([System.IO.Path]::Combine($PSScriptRoot, '_common.ps1'))

# Where the user's Documents folder is now (DO-15): a diagnostic report goes there. The app asks Windows once and keeps that answer for as long as it runs, so a folder
# that was moved since (to OneDrive, or to another drive) is asked about here. Only its path is read: the folder is not looked at (DoNotVerify), so nothing is asked of a share.

try {
  $path = [System.Environment]::GetFolderPath([System.Environment+SpecialFolder]::MyDocuments, [System.Environment+SpecialFolderOption]::DoNotVerify)
  if ([string]::IsNullOrEmpty($path)) { throw [System.InvalidOperationException]::new('No folder was told.') }
  Write-Result ('{"path":' + (ConvertTo-JsonString $path) + '}')
} catch {
  Exit-Failure 'failed' 'The Documents folder could not be read.'
}
