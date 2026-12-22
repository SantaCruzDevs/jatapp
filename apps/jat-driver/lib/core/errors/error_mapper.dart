import 'dart:async';
import 'dart:io';

import 'package:supabase_flutter/supabase_flutter.dart';

import 'app_exception.dart';

class ErrorMapper {
  const ErrorMapper._();

  static AppException map(Object error) {
    if (error is AppException) return error;

    if (error is AuthApiException) {
      final msg = error.message.toLowerCase();
      if (msg.contains('invalid login credentials') ||
          msg.contains('invalid_credentials')) {
        return const AuthCredentialsException();
      }
      if (msg.contains('banned') || msg.contains('disabled')) {
        return const AccountInactiveException();
      }
      if (msg.contains('refresh_token') ||
          msg.contains('jwt') ||
          msg.contains('expired') ||
          error.statusCode == '401') {
        return const SessionRevokedException();
      }
      return NetworkOrServerException(error.message, error);
    }

    if (error is AuthException) {
      return NetworkOrServerException(error.message, error);
    }

    if (error is PostgrestException) {
      final code = (error.code ?? '').toUpperCase().trim();
      final msg = error.message.toLowerCase();

      if (code == 'PGRST301' ||
          code == '401' ||
          msg.contains('jwt expired') ||
          msg.contains('invalid jwt')) {
        return const SessionRevokedException();
      }

      if (code == '42501') {
        if (msg.contains('cuenta inactiva') ||
            msg.contains('dado de baja') ||
            msg.contains('usuario inactivo')) {
          return const AccountInactiveException();
        }
        if (msg.contains('sesión revocada') ||
            msg.contains('sesion revocada') ||
            msg.contains('autenticación de usuario requerida') ||
            msg.contains('autenticacion de usuario requerida') ||
            msg.contains('autenticación requerida') ||
            msg.contains('autenticacion requerida') ||
            msg.contains('auth.uid') ||
            msg.contains('jwt')) {
          return const SessionRevokedException();
        }
        return UnauthorizedActionException(error.message, error);
      }

      return NetworkOrServerException(error.message, error);
    }

    if (error is SocketException || error is TimeoutException) {
      return NetworkOrServerException(
        'Sin conexión a internet o tiempo de espera agotado.',
        error,
      );
    }

    return NetworkOrServerException(
      'Ocurrió un error inesperado al comunicarse con MotoJAT.',
      error,
    );
  }
}
