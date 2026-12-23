sealed class AppException implements Exception {
  const AppException(this.message, {this.code, this.cause});

  final String message;
  final String? code;
  final Object? cause;

  @override
  String toString() => 'AppException(code: $code, message: $message)';
}

final class AuthCredentialsException extends AppException {
  const AuthCredentialsException([
    super.message = 'Correo o contraseña incorrectos.',
  ]) : super(code: 'AUTH_INVALID_CREDENTIALS');
}

final class AccountInactiveException extends AppException {
  const AccountInactiveException([
    super.message =
        'Su cuenta ha sido desactivada. Comuníquese con administración.',
  ]) : super(code: 'ACCOUNT_INACTIVE');
}

final class SessionRevokedException extends AppException {
  const SessionRevokedException([
    super.message =
        'Su sesión expiró o fue revocada. Inicie sesión nuevamente.',
  ]) : super(code: 'SESSION_REVOKED');
}

final class UnauthorizedRoleException extends AppException {
  const UnauthorizedRoleException([
    super.message =
        'Esta aplicación es exclusiva para conductores (rol DRIVER).',
  ]) : super(code: 'UNAUTHORIZED_ROLE');
}

final class DriverProfileMissingException extends AppException {
  const DriverProfileMissingException([
    super.message =
        'Su cuenta no tiene un registro operativo de motoquero vinculado.',
  ]) : super(code: 'DRIVER_PROFILE_MISSING');
}

final class NetworkOrServerException extends AppException {
  const NetworkOrServerException([
    super.message =
        'No se pudo conectar con el servidor. Verifique su conexión e intente nuevamente.',
    Object? cause,
  ]) : super(code: 'NETWORK_OR_SERVER', cause: cause);
}

final class UnauthorizedActionException extends AppException {
  const UnauthorizedActionException([
    super.message = 'No tiene permisos para ejecutar esta acción.',
    Object? cause,
  ]) : super(code: 'UNAUTHORIZED_ACTION', cause: cause);
}

final class DeviceTokenConflictException extends AppException {
  const DeviceTokenConflictException([
    super.message =
        'Este dispositivo está asociado a otra cuenta activa de conductor.',
    Object? cause,
  ]) : super(code: 'TOKEN_OWNED_BY_OTHER_ACTIVE_USER', cause: cause);
}
