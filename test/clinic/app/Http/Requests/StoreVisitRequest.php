<?php
namespace App\Http\Requests;

use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class StoreVisitRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    public function rules(): array
    {
        return [
            'pet_id' => ['required', Rule::exists('pets', 'id')->whereNull('deleted_at')],
            'vet_id' => 'required|exists:vets,id',
            'starts_at' => 'required|date',
            'reason' => 'nullable|string',
        ];
    }
}
