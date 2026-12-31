{
  inputs.lib.url = "github:o/lib";
  inputs.archive.url = "https://example.org/archive.tar.gz";
  outputs = { self, lib, archive }: { };
}
