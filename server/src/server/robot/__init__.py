import os

from server.robot.fairino import FairinoRobot
from server.robot.fake import FakeRobot
from server.robot.port import RobotError, RobotPort, RobotState

__all__ = ["FairinoRobot", "FakeRobot", "RobotError", "RobotPort", "RobotState", "make_robot"]


def make_robot() -> RobotPort:
    kind = os.environ.get("FARINO_ROBOT", "fake")
    if kind == "fake":
        return FakeRobot()
    if kind == "fairino":
        return FairinoRobot(os.environ.get("FARINO_ROBOT_IP", "192.168.58.2"))
    raise ValueError(f"FARINO_ROBOT desconocido: {kind!r} (usa fake o fairino)")
