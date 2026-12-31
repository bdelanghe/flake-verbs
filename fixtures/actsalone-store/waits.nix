{ config, lib, pkgs, ... }:
with lib;
let
  cfg = config.programs.tool-d;
in
{
  options.programs.tool-d = {
    enable = mkOption {
      type = types.bool;
      default = false; # "off"; { not a brace
      description = ''
        Turn on the tool; it''\'s off. ''${NOT} a value, { nor a brace.
      '';
    };
    package = mkOption { type = types.package; default = pkgs.hello; };
  };
  config = mkIf (cfg.enable && pkgs.stdenv.isLinux) {
    home.file."tool-d/${cfg.package.name or "x"}".text = "}";
  };
}
