from pathlib import Path

from agent_workbench import __version__

_package_dir = Path(__file__).resolve().parent
__path__ = [str(_package_dir), str(_package_dir.parent / "agent_workbench")]

__all__ = ["__version__"]
